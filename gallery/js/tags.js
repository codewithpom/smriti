// Which tags deserve a filter chip. No imports, so the tests can load it in Node.
const SMALL = 30;
const MOST = 60;

// counts: Map(tag -> number of photos). Generated descriptions add hundreds of one-off tags.
export function commonTags(counts) {
  const all = [...counts].map(([t, n]) => ({ t, n })).sort((a, b) => b.n - a.n || a.t.localeCompare(b.t));
  return all.length <= SMALL ? all : all.filter((tag) => tag.n > 1).slice(0, MOST);
}
