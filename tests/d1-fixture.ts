import { DatabaseSync } from 'node:sqlite';
export function createTestAppStorage() {
  const database = new DatabaseSync(':memory:');
  return {
    database,
    env: {
      CANVAS_COOKIE_SECRET: Buffer.alloc(32, 9).toString('base64'),
      DB: {
        prepare(sql) {
          const statement = database.prepare(sql);
          function bound(parameters = []) {
            return {
              bind: (...values) => bound(values),
              first: async () => statement.get(...parameters) || null,
              all: async () => ({ results: statement.all(...parameters) }),
              run: async () => statement.run(...parameters),
            };
          }
          return bound();
        },
      },
    },
  };
}
