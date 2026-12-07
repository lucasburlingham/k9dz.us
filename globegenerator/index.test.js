const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function page() {
	const listeners = {};
	const elements = Object.fromEntries(['file', 'status', 'globe_source', 'copy_globe_source', 'preview_globe']
		.map(id => [id, {
			textContent: '', disabled: id === 'copy_globe_source',
			addEventListener(type, handler) { listeners[`${id}:${type}`] = handler; }
		}]));
	const readers = [];
	const previews = [];
	const context = vm.createContext({
		document: {
			querySelector: () => ({ addEventListener() {} }),
			getElementById: id => elements[id],
			createRange: () => ({ selectNode() {} }),
			execCommand: () => true
		},
		window: { getSelection: () => ({ removeAllRanges() {}, addRange() {} }) },
		FileReader: class {
			constructor() { this.handlers = {}; readers.push(this); }
			addEventListener(type, handler) { this.handlers[type] = handler; }
			readAsText(file) { this.file = file; }
		},
		Globe: function () {
			const preview = { data: [] };
			for (const method of ['globeImageUrl', 'arcColor', 'showAtmosphere', 'arcDashLength',
				'arcDashGap', 'arcDashAnimateTime', 'pointOfView']) {
				preview[method] = () => preview;
			}
			preview.arcsData = data => { preview.data = data; return preview; };
			previews.push(preview);
			return preview;
		}
	});
	vm.runInContext(fs.readFileSync(path.join(__dirname, '../assets/js/gridstuff.js'), 'utf8'), context);
	const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
	vm.runInContext(html.match(/<script>\s*([\s\S]*?)<\/script>/)[1], context);
	return { context, elements, listeners, readers, previews };
}

function upload(page, text) {
	page.elements.file.files = [{ name: 'log.adi' }];
	page.listeners['file:change']();
	const reader = page.readers.at(-1);
	reader.result = text;
	reader.handlers.load();
}

test('parses length-delimited fields and pairs grids within each record', () => {
	const p = page();
	upload(p, 'ADIF header <PROGRAMID:4>test <EOH>\n' +
		'<CALL:5>AB1CD <COMMENT:11>😀<EOR>abcde <GRIDSQUARE:6:S>FN31PR <MY_GRIDSQUARE:4>em12 <eOr>' +
		'<GRIDSQUARE:4>FN20<EOR>' +
		'<MY_GRIDSQUARE:4>EM12<EOR>' +
		'<MY_GRIDSQUARE:8>EM12ab12<APP_CUSTOM:3>xyz<GRIDSQUARE:4>FN20<EOR>');
	const arcs = JSON.parse(p.elements.globe_source.textContent.replace(/^const arcsData = /, '').replace(/;$/, ''));
	assert.equal(arcs.length, 2);
	assert.equal(arcs[0].startLat, 32.5);
	assert.equal(arcs[0].startLng, -97);
	assert.ok(Math.abs(arcs[0].endLat - 41.729166666666664) < 1e-10);
	assert.ok(Math.abs(arcs[0].endLng - (-72.70833333333333)) < 1e-10);
	assert.ok(Math.abs(arcs[1].startLat - 32.052083333333336) < 1e-10);
	assert.ok(Math.abs(arcs[1].startLng - (-97.9875)) < 1e-10);
	assert.match(p.elements.status.textContent, /Converted 2 contact\(s\)\. Skipped 2/);
	assert.equal(p.previews[0].data.length, 2);
	assert.equal(p.elements.copy_globe_source.disabled, false);
});

test('skips malformed, invalid, and unterminated records without losing later records', () => {
	const p = page();
	upload(p, '<bad:length>oops<EOR>' +
		'<GRIDSQUARE:4>ZZ99<MY_GRIDSQUARE:4>EM12<EOR>' +
		'<BROKEN<GRIDSQUARE:4>FN20<MY_GRIDSQUARE:4>EM12<EOR>' +
		'<GRIDSQUARE:4>FN20<MY_GRIDSQUARE:4>EM12<EOR>' +
		'<GRIDSQUARE:99>short');
	assert.match(p.elements.status.textContent, /Converted 1 contact\(s\)\. Skipped 4/);
	assert.equal(p.previews[0].data.length, 1);
});

test('reuses the preview, ignores stale reads, and reports read errors', () => {
	const p = page();
	upload(p, '<GRIDSQUARE:4>FN20<MY_GRIDSQUARE:4>EM12<EOR>');
	p.elements.file.files = [{ name: 'old.adi' }];
	p.listeners['file:change']();
	const old = p.readers.at(-1);
	p.elements.file.files = [{ name: 'new.adi' }];
	p.listeners['file:change']();
	const latest = p.readers.at(-1);
	old.result = '<GRIDSQUARE:4>FN20<MY_GRIDSQUARE:4>EM12<EOR>';
	old.handlers.load();
	assert.equal(p.elements.status.textContent, 'Reading file...');
	latest.result = '<GRIDSQUARE:4>FN20<MY_GRIDSQUARE:4>EM12<EOR>';
	latest.handlers.load();
	assert.equal(p.previews.length, 1);
	assert.equal(p.previews[0].data.length, 1);
	p.listeners['file:change']();
	p.readers.at(-1).handlers.error();
	assert.equal(p.elements.status.textContent, 'Could not read the file.');
	assert.equal(p.previews[0].data.length, 0);
	assert.equal(p.elements.copy_globe_source.disabled, true);
});

test('reports unavailable globe and copy failures without hiding the array', () => {
	const p = page();
	delete p.context.Globe;
	upload(p, '<GRIDSQUARE:4>FN20<MY_GRIDSQUARE:4>EM12<EOR>');
	assert.match(p.elements.status.textContent, /Could not load the globe preview/);
	assert.match(p.elements.globe_source.textContent, /startLat/);
	p.context.document.execCommand = () => false;
	p.listeners['copy_globe_source:click']();
	assert.match(p.elements.status.textContent, /Could not copy/);
});
