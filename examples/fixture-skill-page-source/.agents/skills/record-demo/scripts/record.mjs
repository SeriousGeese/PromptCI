import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'

const browser = await chromium.launch()
const page = await browser.newPage()
await page.goto('http://localhost:5420/')

// Near miss: the page runs text read from a file, not a function written here.
const extra = readFileSync(process.env.DEMO_STEP_FILE, 'utf8')
await page.evaluate(([src]) => new Function(src)(), [extra])
// Near miss: a toString() inside the callback is not a function's source handed to the page.
await page.evaluate((code) => {
	const size = code.length.toString()
	return new Function(code)(size)
}, extra)
// Near miss: a buffer read from a file, turned into text, is not a function's source.
const stepBuffer = readFileSync('step.js')
await page.evaluate(([src]) => new Function('return ' + src)()(), [stepBuffer.toString()])
// Near miss: built from a function's source, but evaluated in Node, outside any page call.
const setup = (editor) => editor.selectAll()
const rebuilt = new Function('return ' + setup.toString())()
await page.evaluate(() => window.editor.zoomToFit())
await browser.close()
void rebuilt
