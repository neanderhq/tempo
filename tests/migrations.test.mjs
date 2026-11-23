import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const migrationsFolder = new URL('../drizzle/', import.meta.url);
const journal = JSON.parse(readFileSync(new URL('meta/_journal.json', migrationsFolder), 'utf8'));

function readSnapshot(entry) {
  return JSON.parse(readFileSync(new URL(`meta/${String(entry.idx).padStart(4, '0')}_snapshot.json`, migrationsFolder), 'utf8'));
}

test('migration journal and snapshots form a complete ordered chain', () => {
  assert.ok(journal.entries.length > 0);
  assert.deepEqual(readdirSync(migrationsFolder).filter((name) => name.endsWith('.sql')).sort(), journal.entries.map((entry) => `${entry.tag}.sql`).sort());
  assert.deepEqual(readdirSync(new URL('meta/', migrationsFolder)).filter((name) => name.endsWith('_snapshot.json')).sort(), journal.entries.map((entry) => `${String(entry.idx).padStart(4, '0')}_snapshot.json`));
  let previousId = '00000000-0000-0000-0000-000000000000';
  let previousTimestamp = 0;
  const snapshotIds = new Set();
  for (const [index, entry] of journal.entries.entries()) {
    const snapshot = readSnapshot(entry);
    assert.equal(entry.idx, index);
    assert.ok(entry.when > previousTimestamp, entry.tag);
    assert.equal(snapshot.prevId, previousId, entry.tag);
    assert.ok(!snapshotIds.has(snapshot.id), entry.tag);
    snapshotIds.add(snapshot.id);
    previousId = snapshot.id;
    previousTimestamp = entry.when;
  }
});

test('every migration snapshot has valid foreign-key targets and index columns', () => {
  for (const entry of journal.entries) {
    const snapshot = readSnapshot(entry);
    for (const table of Object.values(snapshot.tables)) {
      for (const index of Object.values(table.indexes)) {
        for (const column of index.columns.filter((column) => !column.isExpression)) {
          assert.ok(table.columns[column.expression], `${entry.tag}: ${index.name} column ${column.expression}`);
        }
      }
      for (const foreignKey of Object.values(table.foreignKeys)) {
        const context = `${entry.tag}: ${foreignKey.name}`;
        const target = snapshot.tables[`${foreignKey.schemaTo ?? 'public'}.${foreignKey.tableTo}`];
        assert.ok(target, context);
        assert.equal(foreignKey.columnsFrom.length, foreignKey.columnsTo.length, context);
        for (const column of foreignKey.columnsFrom) assert.ok(table.columns[column], context);
        for (const column of foreignKey.columnsTo) assert.ok(target.columns[column], context);
        const uniqueKeys = [
          Object.values(target.columns).filter((column) => column.primaryKey).map((column) => column.name),
          ...Object.values(target.compositePrimaryKeys).map((key) => key.columns),
          ...Object.values(target.uniqueConstraints).map((key) => key.columns),
          ...Object.values(target.indexes).filter((index) => index.isUnique && !index.where && index.columns.every((column) => !column.isExpression)).map((index) => index.columns.map((column) => column.expression)),
        ];
        assert.ok(uniqueKeys.some((columns) => columns.length === foreignKey.columnsTo.length && columns.every((column) => foreignKey.columnsTo.includes(column))), `${context} requires an existing primary or unique key`);
      }
    }
  }
});

test('import batch unique key is created before the import-row foreign key', () => {
  const statements = journal.entries.flatMap((entry) => readFileSync(new URL(`${entry.tag}.sql`, migrationsFolder), 'utf8').split('--> statement-breakpoint'));
  const createBatch = statements.findIndex((statement) => /CREATE TABLE "import_batches"/.test(statement));
  const addForeignKey = statements.findIndex((statement) => /ADD CONSTRAINT "import_rows_batch_company_fk"/.test(statement));
  assert.ok(createBatch >= 0 && addForeignKey > createBatch);
  assert.match(statements[createBatch], /CONSTRAINT "import_batches_company_id_id_unique" UNIQUE\("company_id","id"\)/);
});
