const { AsyncLocalStorage } = require("node:async_hooks");

const writeContext = new AsyncLocalStorage();

function runWithDatabaseWriteContext(context, callback) {
    return writeContext.run(context, callback);
}

function logDatabaseWrite({ rowsWritten = 0, statements = 0, collections = [], records = 0 }) {
    if (!rowsWritten) return;
    const context = writeContext.getStore() ?? { endpoint: "background", method: "INTERNAL" };
    console.log(JSON.stringify({
        event: "d1_write",
        endpoint: context.endpoint,
        method: context.method,
        rowsWritten,
        statements,
        collections: [...new Set(collections)].sort(),
        records,
    }));
}

module.exports = { runWithDatabaseWriteContext, logDatabaseWrite };
