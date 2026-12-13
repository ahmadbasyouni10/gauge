export function createReader() {
  let state = 'start'
  let row = []
  let field = ''

  function endField() {
    row.push(field)
    field = ''
    state = 'start'
  }

  function endRow() {
    endField()
    const completed = row
    row = []
    return completed
  }

  return {
    write(chunk) {
      const rows = []
      for (const char of chunk) {
        if (state === 'quoted') {
          if (char === '"') state = 'afterQuote'
          else field += char
        } else if (state === 'cr') {
          if (char !== '\n') throw new SyntaxError('Expected LF')
          rows.push(endRow())
        } else if (char === ',') endField()
        else if (char === '\n') rows.push(endRow())
        else if (char === '\r') state = 'cr'
        else if (char === '"') {
          if (state === 'plain') throw new SyntaxError('Stray quote')
          if (state === 'afterQuote') field += '"'
          state = 'quoted'
        } else {
          if (state === 'afterQuote') throw new SyntaxError('Expected delimiter')
          field += char
          state = 'plain'
        }
      }
      return rows
    },
    finish() {
      if (state === 'quoted' || state === 'cr') throw new SyntaxError('Unexpected EOF')
      return row.length || state !== 'start' ? [endRow()] : []
    },
  }
}
