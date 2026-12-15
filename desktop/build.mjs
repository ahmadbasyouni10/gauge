import { copyFile, readdir } from 'node:fs/promises'

for (const name of await readdir('src')) {
  if (/\.(css|html|svg)$/.test(name)) await copyFile('src/' + name, 'dist/' + name)
}
for (const file of ['inter.woff2', 'Inter-LICENSE.txt']) {
  await copyFile('../web/' + file, 'dist/' + file)
}
