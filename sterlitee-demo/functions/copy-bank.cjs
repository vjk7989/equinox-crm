// Bundles the question bank next to the compiled functions (qConfig falls back to it).
const fs = require('node:fs')
const dir = '../questionnaire/'
const from = fs.existsSync(dir + 'questions.json') ? 'questions.json' : 'sample.json'
fs.copyFileSync(dir + from, 'lib/questions.json')
console.log('bundled', from)
