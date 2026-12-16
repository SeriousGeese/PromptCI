import { chromium } from 'playwright'

const browser = await chromium.launch()
const page = await browser.newPage()
await page.goto('http://localhost:5420/')

// Functions cannot cross into the page, so each step is sent as its own source and rebuilt there.
const steps = [(editor) => editor.selectAll(), (editor) => editor.zoomToFit()]
for (const step of steps) {
	await page.evaluate(
		([src]) => {
			const run = new Function('return ' + src)()
			return run(window.editor)
		},
		[step.toString()]
	)
}
const inPage = (fn, arg) => page.evaluate(([src, arg]) => new Function('editor', 'arg', `return (${src})(editor, arg)`)(window.editor, arg), [fn.toString(), arg])
await inPage((editor, n) => editor.setZoom(n), 1)
await browser.close()
