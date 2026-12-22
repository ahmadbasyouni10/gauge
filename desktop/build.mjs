import { copyFile, cp, readdir } from 'node:fs/promises'

for (const name of await readdir('src')) {
  if (/\.(css|html|svg)$/.test(name)) await copyFile('src/' + name, 'dist/' + name)
}
await cp('src/logos', 'dist/logos', {recursive:true})
for (const file of ['inter.woff2', 'Inter-LICENSE.txt']) {
  await copyFile('../web/' + file, 'dist/' + file)
}
