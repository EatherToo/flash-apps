/** Dexie boundary for the on-disk binary representation. */
import Dexie from "dexie";

/** Keep Blob as the domain API, but never ask IndexedDB to serialize a new
 * Blob/File. WebKit ephemeral stores support bytes even when Blob writes fail. */
export function installBinaryStorage(database: Dexie) {
  database.use({
    stack: "dbcore",
    name: "toolbox-binary-bytes",
    create: (down) => ({
      ...down,
      table(name) {
        const table = down.table(name);
        if (name !== "blobs") return table;
        return {
          ...table,
          mutate(request) {
            if (request.type !== "add" && request.type !== "put")
              return table.mutate(request);
            // Blob reads are asynchronous. Dexie keeps the owning transaction
            // alive so source/reference writes still commit or roll back together.
            return Dexie.waitFor(
              Promise.all(
                request.values.map(async (value) =>
                  value?.data instanceof Blob
                    ? { ...value, data: await value.data.arrayBuffer() }
                    : value,
                ),
              ),
            ).then((values) => table.mutate({ ...request, values }));
          },
        };
      },
    }),
  });
  database.table("blobs").hook("reading", (value) => {
    if (value === undefined) return value;
    if (!(value.data instanceof ArrayBuffer))
      throw new Error("INVALID_BINARY_STORAGE: expected ArrayBuffer");
    return { ...value, data: new Blob([value.data], { type: value.mime }) };
  });
}
