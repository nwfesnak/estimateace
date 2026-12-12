// Test stub for '@/lib/supabase/admin': in-memory "estimates" table (globalThis.__eaRec.rows).
export function getSupabaseAdmin() {
  const rows = globalThis.__eaRec.rows;
  const log = globalThis.__eaRec.dbLog;
  return {
    from(table) {
      if (table !== 'estimates') throw new Error('unexpected table ' + table);
      return {
        select() {
          const f = {};
          const q = {
            eq(k, v) { f[k] = v; return q; },
            async maybeSingle() {
              const r = rows.find((x) => Object.entries(f).every(([k, v]) => x[k] === v));
              return { data: r ? structuredClone(r) : null, error: null };
            },
          };
          return q;
        },
        update(patch) {
          const f = {};
          const q = {
            eq(k, v) { f[k] = v; return q; },
            then(res, rej) {
              log.push({ op: 'update', patch: structuredClone(patch) });
              if (globalThis.__eaRec.dbFail) return Promise.resolve({ error: { message: 'db down' } }).then(res, rej);
              const r = rows.find((x) => Object.entries(f).every(([k, v]) => x[k] === v));
              if (r) Object.assign(r, structuredClone(patch));
              return Promise.resolve({ error: null }).then(res, rej);
            },
          };
          return q;
        },
      };
    },
  };
}
