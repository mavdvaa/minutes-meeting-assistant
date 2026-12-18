const { handleSummarize } = require("../app-server");

module.exports = handleSummarize;
module.exports.config = { api: { bodyParser: false } };
