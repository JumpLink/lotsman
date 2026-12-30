/** Somebody who opens a page and is then killed: prints the scope's name when the page is there. Argument: a page. */

import { readFileSync } from 'node:fs';

import { openPage } from '@lotsman/page';

const [viewer, file, order] = process.argv.slice(2);
const page = openPage({
  viewer: viewer!,
  page: { html: readFileSync(file!, 'utf8'), title: 'Test', madeBy: 'Made by a test', theme: 'light' },
  onReport: (report) => {
    if (report.kind !== 'loaded') return;
    if (order) page.send({ do: order });
    console.log(page.unit);
  },
});
void page.ended.then((end) => {
  console.log(JSON.stringify(end));
  process.exit(1);
});
