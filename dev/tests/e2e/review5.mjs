// ChatGPT review 5 fixes (F111-F117): no result before the minimum overs, no calculator inputs in
// Google Analytics, NRR working that adds up, impossible wicket columns, all-out run rate, row limits.
import { fresh, eq, ok, outs, watch } from './lib.mjs';

async function open(ctx, url) {
	const page = await ctx.newPage();
	const errors = watch(page);
	page.noErrors = () => eq(errors.join(' | '), '', 'page errors');
	await page.goto(fresh(url), { waitUntil: 'load' });
	return page;
}

/** The same check on the page PHP rendered (JavaScript off) and with the scripts running. */
const both = (name, path, check) => [false, true].map((js) => ({
	name: `${name}, JavaScript ${js ? 'on' : 'off'}`,
	context: { javaScriptEnabled: js },
	run: async ({ ctx, base }) => {
		const page = await ctx.newPage();
		await page.goto(fresh(base + path), { waitUntil: 'load' });
		const o = {};
		for (const k of ['label', 'big', 'line', 'warn', 'nrnote', 'steps', 'csteps', 'err']) {
			const el = page.locator(`[data-out="${k}"]`);
			o[k] = await el.count() ? (await el.first().textContent()).trim() : '';
		}
		o.rows = await page.locator('[data-out="rows"] tr').allInnerTexts();
		o.wa = await page.locator('[data-out="wa"]').count() ? decodeURIComponent(await page.locator('[data-out="wa"]').first().getAttribute('href')) : '';
		check(o);
	}
}));

/** The "If rain takes overs now" table (G1), as PHP rendered it and after the scripts ran. */
const rain = (name, path, check) => [false, true].map((js) => ({
	name: `${name}, JavaScript ${js ? 'on' : 'off'}`,
	context: { javaScriptEnabled: js },
	run: async ({ ctx, base }) => {
		const page = await ctx.newPage();
		await page.goto(fresh(base + path), { waitUntil: 'load' });
		check({
			note: (await page.locator('[data-out="rainnote"]').textContent()).trim(),
			shown: await page.locator('[data-out="rainwrap"]').isVisible(),
			rows: (await page.locator('[data-out="rainrows"] tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
		});
	}
}));

export default [
	...rain('live tracker: new target if rain takes overs now (G1)', '/live-dls-par-score/?n=20&r=168&g=245&f=t20&x=10-70-2', (o) => {
		ok(o.shown, 'table shown');
		ok(/70\/2 after 10 overs/.test(o.note), 'note: ' + o.note);
		eq(o.rows.map((t) => t.split(' ').slice(0, 3).join(' ')).join(', '), '1 161 19, 2 153 18, 3 144 17, 4 136 16, 5 127 15, 6 118 14, 7 108 13, 8 98 12, 9 88 11, Rest of the', 'overs lost, target, overs');
		eq(o.rows[0], '1 161 19 91 54 10.11', 'first row');
		eq(o.rows[9], 'Rest of the match Par 76: Team 1 wins by 6 runs', 'last row');
	}),
	...rain('live tracker: rain rows under 5 overs and already reached (G1)', '/live-dls-par-score/?n=20&r=168&g=245&f=t20&x=1-5-0', (o) => {
		eq(o.rows.map((t) => t.split(' ')[0]).join(','), '1,2,3,5,10,15,16,Rest', 'overs lost');
		eq(o.rows[6].split(' ').slice(3).join(' '), 'No result: under 5 overs', 'no result row');
		ok(/no result, Team 2 must face at least 5 overs/.test(o.rows[7]), 'rest row: ' + o.rows[7]);
	}),
	...rain('live tracker: rain table says when Team 2 already has the new target (G1)', '/live-dls-par-score/?n=20&r=120&g=245&f=t20&x=12-110-1', (o) => {
		ok(/Already reached: Team 2 wins/.test(o.rows[1]), 'row 2: ' + o.rows[1]);
	}),
	...rain('live tracker: no rain table before a score entry (G1)', '/live-dls-par-score/?n=20&r=168&g=245&f=t20', (o) => {
		ok(!o.shown, 'table hidden');
		ok(/Add Team 2's score/.test(o.note), 'note: ' + o.note);
	}),
	{
		name: 'live tracker: rain table follows a new score entry (G1)',
		run: async ({ ctx, base }) => {
			const page = await open(ctx, base + '/live-dls-par-score/?n=20&r=168&g=245&f=t20&x=10-70-2');
			await page.locator('[data-add]').click();
			await page.locator('.lrow').last().locator('[data-f="r"]').fill('80');
			const note = (await page.locator('[data-out="rainnote"]').textContent()).trim();
			ok(/80\/2 after 11 overs/.test(note), 'note: ' + note);
			eq((await page.locator('[data-out="rainrows"] tr').count()), 9, 'rows (8 + rest)');
			page.noErrors();
		}
	},
	...both('dls calculator: chase ended before 5 overs is a no result (F111)', '/dls-calculator/?n=20&r=168&g=245&c=20&f=t20&b=4-0-16', (o) => {
		eq(o.big, 'No result', 'headline');
		ok(/4 of the 5 overs needed/.test(o.line), 'line: ' + o.line);
		ok(!/wins/.test(o.line + o.steps + o.wa), 'no winner named: ' + o.line + o.steps + o.wa);
	}),
	...both('live tracker: no winner before 5 overs (F111)', '/live-dls-par-score/?n=20&r=168&g=245&f=t20&x=4-50-0', (o) => {
		eq(o.big, '26', 'par still shown');
		ok(/there would be no result/.test(o.line) && !/would win/.test(o.line), 'line: ' + o.line);
		ok(/no result before 5 overs/.test(o.wa), 'share text: ' + o.wa);
	}),
	...both('live tracker: a winner after 5 overs (F111)', '/live-dls-par-score/?n=20&r=168&g=245&f=t20&x=5-50-0', (o) => {
		ok(/Team 2 would win by \d+ runs/.test(o.line), 'line: ' + o.line);
	}),
	...both('par table: columns below the wickets lost are dashes (F114)', '/dls-calculator/?n=20&r=168&g=245&c=20&f=t20&b=10-5-5', (o) => {
		const cells = o.rows[0].split(/\s+/);
		eq(cells.slice(1, 6).join(''), '–––––', 'first row, 0 to 4 down');
		eq(cells[6], '90', 'first row, 5 down');
		ok(/Dash: more wickets/.test(o.nrnote), 'note: ' + o.nrnote);
	}),
	...both('nrr: the working adds up (F113)', '/net-run-rate-calculator/?q=20&x=100-19.3-100-18.2', (o) => {
		ok(/5\.128205 − 5\.454545 = -0\.326/.test(o.csteps || o.steps), 'working: ' + (o.csteps || o.steps));
	}),
	...both('run rate: all out ends the chase (F115)', '/run-rate-calculator/?u=c&n=20&t=181&r=130&o=16&k=10', (o) => {
		eq(o.big, 'Lost', 'headline');
		eq(o.line, 'All out: short by 50 runs.', 'line');
	}),
	{
		name: 'dls calculator: the add button says when 10 stoppages are reached (F116)',
		run: async ({ ctx, base }) => {
			const page = await open(ctx, base + '/dls-calculator/');
			const box = page.locator('.tool__group', { has: page.locator('[data-stops="b"]') }), add = box.locator('[data-add]');
			for (let i = 0; i < 10; i++) {
				await add.click();
			}
			ok(await add.isDisabled(), 'button disabled');
			eq(await add.textContent(), 'Limit reached: 10 stoppages an innings', 'button text');
			await box.locator('[data-remove]').first().click();
			eq(await add.textContent(), '+ Add Team 2 stoppage', 'button back');
			page.noErrors();
		}
	},
	{
		name: 'saved match and table come back without sending them to the server (F112)',
		run: async ({ ctx, base }) => {
			const page = await open(ctx, base + '/live-dls-par-score/');
			await page.evaluate(() => {
				localStorage.setItem('dlscalc-live', 'n=20&r=171&g=245&f=t20&x=6-50-1');
				localStorage.setItem('dlscalc-nrr', 'u=t&q=20&x=168-20-151-20&t=Lions~4~3~6~640~78.2~600~80_Tigers~4~2~4~610~80~590~79.3&y=2&v=1&o=1&k=f&e=180&h=20&d=2');
			});
			const docs = [];
			page.on('request', (r) => r.isNavigationRequest() && docs.push(r.url()));
			await page.goto(fresh(base + '/live-dls-par-score/'), { waitUntil: 'load' });
			eq(await page.locator('form [name=r]').inputValue(), '171', 'tracker score restored');
			eq(await page.locator('.lrow [data-f="r"]').first().inputValue(), '50', 'score log restored');
			ok(/x=6-50-1/.test(page.url()), 'address carries the match: ' + page.url());
			await page.goto(fresh(base + '/net-run-rate-calculator/'), { waitUntil: 'load' });
			eq(await page.locator('.trow [data-f="n"]').first().inputValue(), 'Lions', 'table restored');
			eq(await page.locator('[data-tab="t"]').getAttribute('aria-pressed'), 'true', 'scenario tab restored');
			eq(await page.locator('select[name=y]').inputValue(), '2', 'your team restored');
			eq(docs.length, 2, 'page loads: ' + docs.join(' '));
			ok(!docs.some((u) => /Lions|x=6-50/.test(u)), 'saved data not in a request');
			page.noErrors();
		}
	},
	{
		// The real gtag.js runs here; what it would send is answered on this machine, so nothing is counted.
		name: 'analytics: one page view per visit, without calculator inputs (F112)',
		run: async ({ ctx, base }) => {
			const views = [], all = [];
			await ctx.route(/googletagmanager\.com\/gtag/, (r) => r.continue());
			await ctx.route(/\/g\/collect|google-analytics\.com|analytics\.google\.com/, (r) => {
				const q = r.request(), common = new URL(q.url()).searchParams;
				all.push(decodeURIComponent(q.url() + ' ' + (q.postData() || '')));
				for (const line of (q.postData() || '').split('\n')) {
					const s = new URLSearchParams(line), get = (k) => s.get(k) || common.get(k) || '';
					if (get('en') === 'page_view') {
						views.push(get('dl') + ' from ' + get('dr'));
					}
				}
				r.fulfill({ status: 204, body: '' });
			});
			const page = await open(ctx, base + '/run-rate-calculator/?u=c&n=20&t=181&r=92&o=12.4&utm_source=test');
			await page.waitForFunction(() => window.google_tag_manager, null, { timeout: 15000 });
			await page.waitForTimeout(1500);
			for (const v of ['95', '96', '97']) {
				await page.fill('[name=r]', v);
				await page.waitForTimeout(400);
			}
			ok(/r=97/.test(page.url()), 'address still follows the inputs');
			// The WhatsApp link opens, but its message (score and result link) is not reported as a click.
			await ctx.route(/wa\.me/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '' }));
			const [share] = await Promise.all([ctx.waitForEvent('page'), page.locator('[data-out="wa"]').click()]);
			ok(/wa\.me/.test(share.url()) || await share.waitForURL(/wa\.me/).then(() => true), 'WhatsApp link opens');
			await share.close();
			await page.bringToFront();
			await page.waitForTimeout(6000);
			eq(views.join(' | '), base + '/run-rate-calculator/?utm_source=test from ', 'page views');
			ok(!/r=97|wa\.me/.test(all.join(' ')), 'no inputs in any analytics hit');
		}
	}
];
