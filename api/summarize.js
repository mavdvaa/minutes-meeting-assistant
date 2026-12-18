const { handleSummarize } = require("../server");

module.exports = handleSummarize;
module.exports.config = { api: { bodyParser: false } };
