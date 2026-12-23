// The smriti-live Worker. It has no public address: Pages Functions reach the two objects through bindings.
export { Hub } from './hub.js';
export { Table } from './table.js';

export default {
  fetch() {
    return new Response('not_found', { status: 404 });
  },
};
