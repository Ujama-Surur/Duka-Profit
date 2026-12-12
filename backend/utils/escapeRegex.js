// Escape user input before embedding it in a RegExp, so names like "Drinks ("
// don't crash the query and patterns like "(a+)+$" can't cause ReDoS.
module.exports = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
