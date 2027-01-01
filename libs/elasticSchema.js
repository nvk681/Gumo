// The layout of a new index. An index that exists already is never changed.
const { ANALYZERS, ICU_LANGUAGES } = require('./language.js')

// Written into new indexes, so later crawls know that the language fields are there.
const LAYOUT = 1

// Elasticsearch refuses a document with a longer exact value: 32766 bytes, and a character can take 4.
const MAX_KEYWORD = 8191

// "keyword" is the name Elasticsearch gives to the exact value when it guesses, so older searches keep working.
const exact = { type: 'keyword', ignore_above: MAX_KEYWORD, fields: { keyword: { type: 'keyword', ignore_above: MAX_KEYWORD } } }
const text = { type: 'text', fields: { keyword: { type: 'keyword', ignore_above: 256 } } }

/*
 * withIcu   use the ICU plugin for Asian languages. Creating the index fails when it is not installed
 * semantic  true, or the name of an inference endpoint, to add a field for search by meaning
 */
function createLayout ({ withIcu, semantic }) {
  const content = {}
  for (const [language, analyzer] of Object.entries(ANALYZERS)) content[language] = { type: 'text', analyzer }
  if (withIcu) for (const language of ICU_LANGUAGES) content[language] = { type: 'text', analyzer: 'gumo_icu' }

  return {
    ...(withIcu && {
      settings: {
        analysis: { analyzer: { gumo_icu: { type: 'custom', char_filter: ['icu_normalizer'], tokenizer: 'icu_tokenizer' } } }
      }
    }),
    mappings: {
      _meta: { gumo: { layout: LAYOUT } },
      properties: {
        title: text,
        link: exact,
        parent: exact,
        hash: exact,
        dump: { ...text, ...(semantic && { copy_to: 'semantic' }) },
        meta: { properties: { description: text, keywords: text } },
        content: { properties: content },
        language: { type: 'keyword' },
        charset: { type: 'keyword' },
        charsetSource: { type: 'keyword' },
        contentType: { type: 'keyword', ignore_above: 256 },
        hasHiddenText: { type: 'boolean' },
        attachmentError: { type: 'text' },
        ...(semantic && { semantic: { type: 'semantic_text', ...(typeof semantic === 'string' && { inference_id: semantic }) } })
      }
    }
  }
}

/*
 * Reads PDF, Word and similar files. Their text goes into the same fields as the text of web pages.
 * A file that cannot be read, such as an encrypted one, is stored without text and with the reason.
 */
function createAttachmentPipeline (userPipeline) {
  return {
    description: 'Created by Gumo for elastic.attachments',
    processors: [
      {
        attachment: {
          field: 'data',
          remove_binary: true,
          indexed_chars: 1000000,
          properties: ['content', 'title', 'language'],
          on_failure: [
            { remove: { field: 'data', ignore_missing: true } },
            { set: { field: 'attachmentError', value: '{{{_ingest.on_failure_message}}}' } }
          ]
        }
      },
      { set: { field: 'dump', copy_from: 'attachment.content', ignore_empty_value: true } },
      { set: { field: 'title', copy_from: 'attachment.title', ignore_empty_value: true } },
      { set: { field: 'language', copy_from: 'attachment.language', ignore_empty_value: true, override: false } },
      { remove: { field: 'attachment', ignore_missing: true } },
      ...(userPipeline ? [{ pipeline: { name: userPipeline } }] : [])
    ]
  }
}

module.exports = { createLayout, createAttachmentPipeline }
