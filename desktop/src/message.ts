// Chat is local text. Never give a reply control over the document or network.
function inline(parent: Node, text: string) {
  text = text.replace(/^( *)\*[ \t]+(?=\S)/gm, '$1• ')
  let end = 0
  for (const part of text.matchAll(/\*\*([^*\n]+)\*\*|`([^`\n]+)`/g)) {
    parent.appendChild(document.createTextNode(text.slice(end, part.index)))
    const node = document.createElement(part[1] ? 'strong' : 'code')
    node.textContent = part[1] || part[2] || ''
    parent.appendChild(node)
    end = (part.index || 0) + part[0].length
  }
  parent.appendChild(document.createTextNode(text.slice(end)))
}

export function answer(node: Element, text: string) {
  const fragment = document.createDocumentFragment()
  let end = 0
  // An unfinished fence stays code, including on interruption.
  for (const block of text.matchAll(/```[^`\n]*\n([\s\S]*?)(?:```|$)/g)) {
    inline(fragment, text.slice(end, block.index))
    const pre = document.createElement('pre')
    pre.textContent = block[1] || ''
    fragment.appendChild(pre)
    end = (block.index || 0) + block[0].length
  }
  inline(fragment, text.slice(end))
  node.replaceChildren(fragment)
}
