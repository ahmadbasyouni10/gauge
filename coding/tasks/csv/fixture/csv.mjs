export function createReader() {
  let carry = ''

  function decode(line) {
    return line.split(',')
  }

  return {
    write(chunk) {
      const lines = (carry + chunk).split(/\r?\n/)
      carry = lines.pop()
      return lines.map(decode)
    },
    finish() {
      return carry ? [decode(carry)] : []
    },
  }
}
