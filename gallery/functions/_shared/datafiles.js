// WEB_FILES ("photos:<hash>,people:<hash>,...") is written into every deploy by ci_scan.publish, so knowing
// which data version is current needs no storage read.
const ENTRY = /^(photos|people|graph|questions|clusters|vectors|diary):([0-9a-f]{16})$/;

export function dataVersions(env) {
  const entries = (env.WEB_FILES || '').split(',').map((part) => ENTRY.exec(part)).filter(Boolean);
  return new Map(entries.map(([, name, hash]) => [name, hash]));
}
