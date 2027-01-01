// Work that needs the whole page as a tree: own fields, main text and Markdown. Only used when one of them is on.
const { Parser } = require('htmlparser2')
const { DomHandler } = require('domhandler')
const { compile, selectAll } = require('css-select')
const { createVisibility, SEPARATE_TEXT } = require('./html.js')
const { removeInvisible } = require('./text.js')
const { resolveUrl } = require('./urls.js')

const MAX_DEPTH = 200 // deeper elements are read as plain text, so a hostile page cannot overflow the stack
const MAX_TREE_DEPTH = 512 // the same limit as in Chrome. Deeper elements become neighbours instead of children
const isElement = (node) => node.attribs !== undefined
const isText = (node) => node.type === 'text'

// Calls open and close for every node, without recursion.
function walk (root, open, close = () => {}) {
  const stack = [{ node: root, next: 0 }]
  while (stack.length > 0) {
    const top = stack.at(-1)
    const child = top.node.children?.[top.next++]
    if (child === undefined) {
      if (stack.length > 1) close(top.node)
      stack.pop()
    } else if (open(child) !== false) {
      stack.push({ node: child, next: 0 })
    } else {
      close(child)
    }
  }
}

class LimitedHandler extends DomHandler {
  tooDeep = 0

  onopentag (name, attributes) {
    super.onopentag(name, attributes)
    if (this.tagStack.length <= MAX_TREE_DEPTH) return
    this.tagStack.pop()
    this.tooDeep++
  }

  // Elements close in the opposite order, so the deepest ones come first.
  onclosetag () {
    if (this.tooDeep > 0) this.tooDeep--
    else super.onclosetag()
  }
}

function parseTree (html) {
  const handler = new LimitedHandler()
  new Parser(handler).end(html)
  return handler.root
}

// Empties the texts that visitors cannot see, in the same way as libs/html.js.
function removeHiddenText (root) {
  const visibility = createVisibility()
  walk(root, (node) => {
    if (isElement(node)) visibility.open(node.name, node.attribs)
    if (isText(node)) node.data = visibility.isVisible() ? removeInvisible(node.data) : ''
  }, (node) => { if (isElement(node)) visibility.close() })
}

const NO_TEXT = new Set(['script', 'style', 'title', 'head', 'template', 'noscript', 'iframe', 'svg', 'math', 'object', 'textarea', 'select'])

function textOf (root) {
  const parts = []
  walk(root, (node) => {
    if (isText(node)) parts.push(node.data)
    if (!isElement(node)) return
    if (SEPARATE_TEXT.has(node.name)) parts.push(' ')
    return !NO_TEXT.has(node.name)
  }, (node) => { if (isElement(node) && SEPARATE_TEXT.has(node.name)) parts.push(' ') })
  return parts.join('').replace(/\s+/g, ' ').trim()
}

// ---- Own fields ----

const LINKS = ['href', 'src']

/*
 * rules maps a name to a CSS selector, or to { selector, attr, all }. Returns the values that were found.
 * Addresses in href and src are made absolute.
 */
function extractFields (root, rules, baseUrl) {
  const result = {}
  for (const [name, rule] of Object.entries(rules)) {
    const { selector, attr, all = false } = typeof rule === 'string' ? { selector: rule } : rule
    const values = selectAll(selector, root).map((element) => {
      if (attr === undefined) return textOf(element)
      const value = element.attribs[attr]
      return LINKS.includes(attr) && value !== undefined ? resolveUrl(baseUrl, value) ?? value : value
    }).filter((value) => value !== undefined && value !== '')
    if (all) result[name] = values
    else if (values.length > 0) result[name] = values[0]
  }
  return result
}

// Throws for a rule that cannot work.
function checkRule (rule) {
  const { selector, attr, all, ...rest } = typeof rule === 'string' ? { selector: rule } : rule ?? {}
  if (typeof selector !== 'string' || selector.trim() === '') throw new Error('needs a CSS selector')
  if (attr !== undefined && (typeof attr !== 'string' || attr === '')) throw new Error('has an attr that is not a name')
  if (all !== undefined && typeof all !== 'boolean') throw new Error('has a value for all that is not true or false')
  if (Object.keys(rest).length > 0) throw new Error(`has an unknown setting ${Object.keys(rest)[0]}`)
  compile(selector)
}

// ---- Main text ----

const NEVER_MAIN = 'nav, aside, footer, form, button, dialog, script, style, noscript, template, iframe, svg, ' +
  '[role=navigation], [role=banner], [role=contentinfo], [role=search], [role=complementary], [role=dialog]'
const USUAL_EXTRAS = /(^|[\s_-])(cookies?|consent|breadcrumbs?|sidebar|newsletter|social|share|related|menu|navbar)([\s_-]|$)/i

// Removes elements from the tree. Goes through it once, however many there are.
function removeAll (root, nodes) {
  if (nodes.size === 0) return
  walk(root, (node) => {
    if (nodes.has(node)) return false
    if (node.children) node.children = node.children.filter((child) => !nodes.has(child))
  })
  root.children = root.children.filter((child) => !nodes.has(child))
}

// Returns a Map of each element to { size, links, linkSize }: the length of its text, and how much of it is links.
function measure (root) {
  const sizes = new Map()
  const open = [{ size: 0, links: 0, linkSize: 0 }]
  walk(root, (node) => {
    if (isText(node)) open.at(-1).size += node.data.replace(/\s+/g, ' ').trim().length
    if (!isElement(node)) return
    open.push({ size: 0, links: 0, linkSize: 0 })
    return !NO_TEXT.has(node.name)
  }, (node) => {
    if (!isElement(node)) return
    const own = open.pop()
    if (node.name === 'a') Object.assign(own, { links: 1, linkSize: own.size })
    sizes.set(node, own)
    for (const key of ['size', 'links', 'linkSize']) open.at(-1)[key] += own[key]
  })
  sizes.set(root, open[0])
  return sizes
}

/*
 * Finds the part of a page that is its own content: <main> or a single <article> when there is one, otherwise the page
 * without menus, footers and lists of links. Changes the tree.
 */
function findMain (root) {
  const body = selectAll('body', root)[0] ?? root
  const marked = [selectAll('main, [role=main]', body), selectAll('article', body)]
    .find((found) => found.length === 1 && textOf(found[0]).length > 0)?.[0]
  const main = marked ?? body
  const whole = measure(main).get(main).size
  removeAll(main, new Set(selectAll(NEVER_MAIN, main)))
  if (marked) return main

  // The header of an article belongs to it, the header of the page does not.
  const inArticles = new Set(selectAll('article header', main))
  removeAll(main, new Set(selectAll('header', main).filter((node) => !inArticles.has(node))))
  for (const isExtra of [
    ({ attribs }, { size }) => size < whole * 0.3 && USUAL_EXTRAS.test(`${attribs.class ?? ''} ${attribs.id ?? ''}`),
    ({ name }, { size, links, linkSize }) => ['ul', 'ol', 'div', 'section'].includes(name) && links >= 3 && size < whole * 0.5 && linkSize > size * 0.8
  ]) removeAll(main, new Set([...measure(main)].filter(([node, sizes]) => node !== main && isExtra(node, sizes)).map(([node]) => node)))
  return main
}

// ---- Markdown ----

const escapeText = (text) => text.replace(/[\\`*[\]<]/g, '\\$&').replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
// Characters that only mean something at the start of a line
const escapeStart = (line) => line.replace(/^(\s*)([#>+-]|~~~|=+$)/, '$1\\$2').replace(/^(\s*\d+)([.)])(?=\s)/, '$1\\$2')
const indent = (text, prefix) => text.split('\n').map((line, i) => i === 0 || line === '' ? line : ' '.repeat(prefix.length) + line).join('\n')

// Returns a code block or piece of code with enough backticks around it.
function code (text, isBlock, language = '') {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  if (isBlock) {
    const fence = '`'.repeat(Math.max(3, longest + 1))
    return `${fence}${language}\n${text.replace(/\n$/, '')}\n${fence}`
  }
  const fence = '`'.repeat(longest + 1)
  return text.startsWith('`') || text.endsWith('`') ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`
}

function rawText (root) {
  let text = ''
  walk(root, (node) => { if (isText(node)) text += node.data; else if (node.name === 'br') text += '\n' })
  return text
}

function toMarkdown (root, baseUrl) {
  const address = (link) => {
    const url = link && resolveUrl(baseUrl, link)
    return url && /^(https?|mailto|tel):/.test(url) ? url.replace(/\(/g, '%28').replace(/\)/g, '%29') : null
  }

  // Text within one paragraph
  function inline (nodes, depth) {
    return nodes.map((node) => {
      if (isText(node)) return escapeText(node.data.replace(/\s+/g, ' '))
      if (!isElement(node) || NO_TEXT.has(node.name)) return ''
      if (depth > MAX_DEPTH) return escapeText(textOf(node))
      const inner = () => inline(node.children, depth + 1)
      const around = (mark) => {
        const text = inner()
        const trimmed = text.trim()
        if (!trimmed) return text
        const start = text.length - text.trimStart().length
        return text.slice(0, start) + mark + trimmed + mark + text.slice(start + trimmed.length)
      }
      switch (node.name) {
        case 'br': return '\n'
        case 'strong': case 'b': return around('**')
        case 'em': case 'i': return around('*')
        case 'code': case 'kbd': case 'samp': { const text = rawText(node).replace(/\s+/g, ' '); return text.trim() ? code(text, false) : text }
        case 'img': { const url = address(node.attribs.src); return url ? `![${escapeText((node.attribs.alt ?? '').replace(/\s+/g, ' '))}](${url})` : '' }
        case 'a': { const url = address(node.attribs.href); const text = inner(); return url && text.trim() ? `[${text.trim()}](${url})` : text }
        default: return SEPARATE_TEXT.has(node.name) ? ` ${inner()} ` : inner()
      }
    }).join('')
  }

  const paragraph = (nodes, depth) => inline(nodes, depth).replace(/[^\S\n]+/g, ' ').split('\n').map((line) => escapeStart(line.trim())).join('\n').trim()
  const oneLine = (nodes, depth) => inline(nodes, depth).replace(/\s+/g, ' ').trim()

  function table (node) {
    const rows = selectAll('tr', node).filter((row) => closest(row, 'table') === node)
      .map((row) => row.children.filter((cell) => ['td', 'th'].includes(cell.name)).map((cell) => oneLine(cell.children, 0).replace(/\|/g, '\\|')))
      .filter((row) => row.length > 0)
    if (rows.length === 0) return ''
    const width = Math.max(...rows.map((row) => row.length))
    const line = (cells) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`
    return [line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n')
  }

  function list (node, depth) {
    const start = Number.parseInt(node.attribs.start, 10) || 1
    return node.children.filter((child) => child.name === 'li').map((item, i) => {
      const mark = node.name === 'ol' ? `${start + i}. ` : '- '
      return mark + indent(blocks(item.children, depth + 1, '\n'), mark)
    }).join('\n')
  }

  // Text that is made of paragraphs
  function blocks (nodes, depth, separator = '\n\n') {
    const parts = []
    let open = [] // text and elements that belong to one paragraph
    const finish = () => {
      if (open.length > 0) parts.push(paragraph(open, depth))
      open = []
    }
    for (const node of nodes) {
      if (!isElement(node) || (!SEPARATE_TEXT.has(node.name) && !['img', 'table', 'pre'].includes(node.name) && !hasBlocks(node)) || node.name === 'br') {
        open.push(node)
        continue
      }
      if (node.name === 'img') {
        open.push(node)
        continue
      }
      finish()
      if (NO_TEXT.has(node.name)) continue
      if (depth > MAX_DEPTH) parts.push(escapeText(textOf(node)))
      else if (/^h[1-6]$/.test(node.name)) { const text = oneLine(node.children, depth); if (text) parts.push(`${'#'.repeat(Number(node.name[1]))} ${text}`) }
      else if (node.name === 'hr') parts.push('---')
      else if (node.name === 'pre') parts.push(code(rawText(node), true, /\blanguage-([\w+#-]+)/.exec(selectAll('code', node)[0]?.attribs.class ?? '')?.[1]))
      else if (node.name === 'ul' || node.name === 'ol') parts.push(list(node, depth))
      else if (node.name === 'table') parts.push(table(node))
      else if (node.name === 'blockquote') { const text = blocks(node.children, depth + 1); if (text) parts.push(text.split('\n').map((line) => `> ${line}`.trimEnd()).join('\n')) }
      else parts.push(blocks(node.children, depth + 1))
    }
    finish()
    return parts.filter((part) => part !== '').join(separator)
  }

  return blocks(root.children, 0)
}

function closest (node, name) {
  let parent = node.parent
  while (parent && parent.name !== name) parent = parent.parent
  return parent
}

// Some pages put paragraphs inside a <span> or <a>.
function hasBlocks (node) {
  let found = false
  walk(node, (child) => {
    if (isElement(child) && child.name !== 'br' && SEPARATE_TEXT.has(child.name) && child.name !== 'button') found = true
    return !found
  })
  return found
}

/*
 * Returns { extract, mainText, markdown }, each only when it is asked for.
 *   options  { extract: rules, wantsMainText, wantsMarkdown, hiddenText }
 */
function readContent (html, url, base, { extract = {}, wantsMainText, wantsMarkdown, hiddenText }) {
  const root = parseTree(html)
  const baseUrl = (base && resolveUrl(url, base)) || url
  const result = {}
  if (hiddenText === 'remove') removeHiddenText(root)
  if (Object.keys(extract).length > 0) result.extract = extractFields(root, extract, baseUrl)
  if (wantsMainText || wantsMarkdown) {
    const main = findMain(root)
    if (wantsMainText) result.mainText = textOf(main)
    if (wantsMarkdown) result.markdown = toMarkdown(main, baseUrl)
  }
  return result
}

// A Markdown file that starts with where the text comes from.
function toMarkdownFile ({ title, link, language }, markdown) {
  // JSON strings are valid YAML, whatever they contain.
  const head = { title, url: link, ...(language && { language }) }
  return `---\n${Object.entries(head).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n')}\n---\n\n${markdown}\n`
}

module.exports = { readContent, toMarkdownFile, checkRule }
