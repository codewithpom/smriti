// The smriti-live Worker. It has no public address: Pages Functions reach the objects through bindings.
export { Hub } from './hub.js';
export { Table } from './table.js';
export { Near } from './near.js';

export default {
  fetch() {
    return new Response('not_found', { status: 404 });
  },
};
