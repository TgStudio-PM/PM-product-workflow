#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

function read(relative) {
  const absolute = path.resolve(root, relative);
  if (!absolute.startsWith(root + path.sep)) throw Error('资源路径超出项目范围');
  return fs.readFileSync(absolute, 'utf8').replace(/\r\n?/g, '\n');
}
function scriptText(text) {
  return text.replace(/<\/script/gi, '<\\/script');
}
function build() {
  let html = read('index.html');
  html = html.replace(
    /<link rel="stylesheet" href="([^"]+)"\s*\/?>/g,
    (_, file) => '<style>\n' + read(file).replace(/<\/style/gi, '<\\/style') + '\n</style>'
  );
  html = html.replace(/<script src="([^"]+)"><\/script>/g, (_, file) => {
    const source = read(file).replace(/^\/\/[#@] sourceMappingURL=.*$/gm, '');
    return '<script>\n// ' + file + '\n' + scriptText(source) + '\n</script>';
  });
  const notices = [read('LICENSE')];
  const workbook = 'examples/sample-acceptance.xlsx';
  const data = fs.readFileSync(path.join(root, workbook)).toString('base64');
  html = html.replace(
    /href="examples\/sample-acceptance\.xlsx"\s+download/,
    () =>
      'href="data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' +
      data +
      '" download="sample-acceptance.xlsx"'
  );
  for (const file of fs.readdirSync(path.join(root, 'vendor/licenses')).sort())
    notices.push(file + '\n\n' + read('vendor/licenses/' + file));
  return html.replace(
    '</body>',
    () =>
      '<script type="text/plain" id="license-notices">\n' +
      scriptText(notices.join('\n\n')) +
      '\n</script>\n</body>'
  );
}
if (require.main === module) {
  try {
    const [dest, ...extra] = process.argv.slice(2);
    if (!dest || extra.length)
      throw Error('用法：node tools/build-offline.cjs PM-Acceptance-Audit.html');
    fs.writeFileSync(dest, build(), { flag: 'wx', encoding: 'utf8' });
    console.log(path.resolve(dest));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
module.exports = { build };
