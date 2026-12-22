/*!
 * DLSCalc NRR engine: net run rate across matches, points tables, the qualification solver, the
 * run rate calculator and the batting and bowling stats calculators. Runs in the browser
 * (window.NRR) and in Node (module.exports) for tests.
 * inc/nrr.php is a line-for-line PHP copy, so pages render real results without JavaScript.
 */
(function (root, factory) {
	var api = factory();
	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	} else {
		root.NRR = api;
	}
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var MATCHES_MAX = 30, TEAMS_MAX = 16;

	/**
	 * Overs as typed, tidied: a comma (some Android number pads have no dot) reads as the dot and a
	 * trailing dot ("40.") is dropped (audit F55). Same in dls-engine.js and dlscalc_dls_overs_in() in inc/dls.php.
	 */
	function oversIn(s) {
		return String(s == null ? '' : s).trim().replace(',', '.').replace(/\.(a?)$/, '$1');
	}

	/** "19.4" (19 overs and 4 balls) to 118 balls. NaN if it is not a valid overs figure. */
	function balls(s) {
		s = oversIn(s);
		if (!/^\d{1,3}(\.\d)?$/.test(s)) {
			return NaN;
		}
		var p = s.split('.'), b = p[1] ? parseInt(p[1], 10) : 0;
		return b > 5 ? NaN : parseInt(p[0], 10) * 6 + b;
	}

	/** 118 balls to "19.4". */
	function overs(b) {
		var o = Math.floor(b / 6), r = b % 6;
		return r ? o + '.' + r : String(o);
	}

	function int(s) {
		s = String(s == null ? '' : s).trim();
		return /^\d{1,4}$/.test(s) ? parseInt(s, 10) : NaN;
	}

	/** A number, or null for a missing one (so results stay valid JSON in both engines). */
	function num(x) {
		return isNaN(x) ? null : x;
	}

	function blank(s) {
		return s == null || String(s).trim() === '';
	}

	/** Whether a value was typed as a negative number ("-5"), so the error can say so (audit F39). */
	function neg(v) {
		return /^\s*[-−]\s*\d/.test(String(v == null ? '' : v));
	}

	/**
	 * Whether a runs box holds a scorecard score with wickets ("98/6", "98-6"), which a number box
	 * used to turn into 986 (audit F66). Same in dls-engine.js; PHP: dlscalc_dls_score().
	 */
	function score(v) {
		return /^\s*\d{1,3}\s*[\/\-−]\s*\d{1,2}\s*$/.test(String(v == null ? '' : v));
	}

	/**
	 * Error for a runs box that is not a whole number from 0 to 999, naming the cause (audit F49):
	 * negative, too big or not whole; `empty` for a blank box. As runsErr() in dls-engine.js; PHP: dlscalc_dls_runs_err().
	 */
	function runsErr(raw, who, empty) {
		var s = String(raw == null ? '' : raw).trim();
		if (s === '' || (/^\d+$/.test(s) && parseInt(s, 10) <= 999)) {
			return empty;
		}
		if (score(s)) {
			return who + ': enter runs only, without wickets (98, not 98/6).';
		}
		if (neg(s)) {
			return who + ' cannot be negative.';
		}
		return /^\d+$/.test(s) ? who + ' can be no more than 999.' : who + ' must be a whole number, like 245.';
	}

	/**
	 * Error for an overs figure with more than 5 balls after the dot ("20.7"), naming the field and
	 * the 0-to-5 rule (audit F39); any other bad figure gets the fallback message. As oversHelp() in
	 * dls-engine.js; PHP: dlscalc_nrr_overs_err().
	 */
	function oversErr(label, s, fallback) {
		var m = /^(\d{1,5})\.(\d)a?$/.exec(oversIn(s));
		return m && parseInt(m[2], 10) > 5 ? label + ': ' + m[1] + '.' + m[2] + ' is not valid. Balls after the dot go from 0 to 5, so after ' + m[1] + '.5 comes ' + (parseInt(m[1], 10) + 1) + '.' : fallback;
	}

	/**
	 * num ÷ den rounded half away from zero to d decimals, as text ("13.463", "-5.438"). Works on
	 * whole numbers, so the browser and PHP always agree and exact halves round the same way every
	 * time (audit F38). Copy of fxq() in dls-engine.js and dlscalc_fxq() in inc/dls.php.
	 */
	function fxq(num, den, d) {
		if (den < 0) {
			num = -num;
			den = -den;
		}
		var a = Math.abs(num) * Math.pow(10, d) * 2 + den, v = (a - a % (2 * den)) / (2 * den), s = String(v);
		while (s.length <= d) {
			s = '0' + s;
		}
		return (num < 0 && v ? '-' : '') + (d ? s.slice(0, -d) + '.' + s.slice(-d) : s);
	}

	/** Runs an over, from runs and balls, 3 decimals. */
	function rate3(runs, b) {
		return fxq(runs * 6, b, 3);
	}

	/**
	 * Net run rate of t = [runs for, balls faced, runs against, balls bowled] with a sign,
	 * 3 decimals: "+0.350", "-1.025", "0.000".
	 */
	function nrrText(t) {
		var s = fxq(6 * (t[0] * t[3] - t[2] * t[1]), t[1] * t[3], 3);
		return s.charAt(0) === '-' || s === '0.000' ? s : '+' + s;
	}

	/**
	 * Compares two net run rates exactly: 1 when a is higher, -1 when lower, 0 when equal. NRR is
	 * 6 × (rf × ba − ra × bf) ÷ (bf × ba), so whole-number cross products decide; as floats, two
	 * equal rates can come out a hair apart (audit F25). The products stay below 2^53 for totals up
	 * to 9999 runs and 1049 overs.
	 */
	function cmpNrr(a, b) {
		var x = (a[0] * a[3] - a[2] * a[1]) * (b[1] * b[3]) - (b[0] * b[3] - b[2] * b[1]) * (a[1] * a[3]);
		return x > 0 ? 1 : (x < 0 ? -1 : 0);
	}

	/** Overs as entered in a match row: "18.3" or "18.3a" (bowled out, so the full quota for the match counts). */
	function side(runs, ov, quota) {
		var allOut = /a$/.test(String(ov == null ? '' : ov).trim());
		var b = balls(allOut ? String(ov).trim().slice(0, -1) : ov);
		return { runs: int(runs), at: b, allOut: allOut, b: allOut ? quota : b };
	}

	/**
	 * NRR across matches. p: { q: overs per side, x: matches "168-20-151-20_142-18.3a-145-20" }.
	 * Each match is runs scored - overs faced - runs conceded - overs bowled, with "a" after the overs
	 * when that side was bowled out. Optional fields after those four: the overs per side in this
	 * match when rain cut it ("143-15-120-12a-15"; an all-out side counts these overs), and "n" for a
	 * no result (left out of NRR).
	 */
	function calc(p) {
		var Q = int(p.q);
		if (isNaN(Q) || Q < 1 || Q > 50) {
			return { err: 'Overs per side must be between 1 and 50.' };
		}
		var quota = Q * 6, rows = [], steps = [], rf = 0, bf = 0, ra = 0, ba = 0, counted = 0;
		var parts = blank(p.x) ? [] : String(p.x).split('_').slice(0, MATCHES_MAX);
		for (var i = 0; i < parts.length; i++) {
			var x = parts[i].split('-'), name = 'Match ' + (i + 1);
			if (x.slice(0, 4).join('') === '') {
				continue;
			}
			var nr = x.slice(4).indexOf('n') >= 0, mq = quota;
			// A no result is left out, so its scores need not be complete (audit F63).
			if (nr) {
				rows.push({ n: i + 1, nr: true });
				steps.push(name + ': no result, so it is left out of net run rate.');
				continue;
			}
			var mo = x.slice(4).filter(function (t) {
				return t !== 'n' && t !== '';
			})[0];
			if (mo !== undefined) {
				mq = balls(mo);
				if (isNaN(mq) || mq < 1 || mq > quota) {
					return { err: oversErr(name + ', overs per side in this match', mo, name + ': overs per side in this match must be between 0.1 and ' + Q + '.') };
				}
			}
			var cut = mq < quota, mov = overs(mq);
			var a = side(x[0], x[1], mq), d = side(x[2], x[3], mq);
			if (neg(x[0]) || neg(x[2])) {
				return { err: name + ': runs cannot be negative.' };
			}
			if (score(x[0]) || score(x[2])) {
				return { err: name + ': enter runs only, without wickets (98, not 98/6).' };
			}
			if (isNaN(a.runs) || isNaN(d.runs) || a.runs > 999 || d.runs > 999) {
				return { err: name + ': enter runs scored and runs conceded.' };
			}
			if (isNaN(a.at) || isNaN(d.at)) {
				return { err: oversErr(name + (isNaN(a.at) ? ', overs faced' : ', overs bowled'), isNaN(a.at) ? x[1] : x[3], name + ': enter overs faced and overs bowled, like 19.4 for 19 overs and 4 balls.') };
			}
			if (a.at > mq || d.at > mq || (!a.allOut && a.at === 0) || (!d.allOut && d.at === 0)) {
				return { err: name + ': overs must be more than 0 and no more than ' + mov + ' per side' + (cut ? ' in this match.' : '.') };
			}
			rows.push({ n: i + 1, rf: a.runs, bf: a.b, ra: d.runs, ba: d.b, nr: false, mq: mq });
			counted++;
			rf += a.runs;
			bf += a.b;
			ra += d.runs;
			ba += d.b;
			steps.push(name + (cut ? ' (cut to ' + mov + ' overs a side)' : '') + ': scored ' + a.runs + (a.allOut ? ', all out in ' + overs(a.at) + ' overs, counted as ' + mov : ' in ' + overs(a.b)) +
				' overs; conceded ' + d.runs + (d.allOut ? ', bowling them out in ' + overs(d.at) + ' overs, counted as ' + mov : ' in ' + overs(d.b)) + ' overs.');
		}
		if (!counted) {
			return { err: 'Enter at least one match with a result.' };
		}
		var nrr = nrrText([rf, bf, ra, ba]);
		steps.push('Runs scored: ' + rf + ' in ' + overs(bf) + ' overs = ' + rate3(rf, bf) + ' an over.');
		steps.push('Runs conceded: ' + ra + ' in ' + overs(ba) + ' overs = ' + rate3(ra, ba) + ' an over.');
		// Six decimals, so the subtraction adds up to the rounded answer on screen (audit F113).
		steps.push('Net run rate = ' + fxq(rf * 6, bf, 6) + ' − ' + fxq(ra * 6, ba, 6) + ' = ' + nrr + ' to 3 decimals.');
		return {
			Q: Q, rows: rows, counted: counted, rf: rf, bf: bf, ra: ra, ba: ba, nrr: nrr,
			forRate: rate3(rf, bf), agRate: rate3(ra, ba), steps: steps
		};
	}

	/** Team name as typed, without the characters the permalink uses as separators. */
	function cleanName(s) {
		return String(s == null ? '' : s).replace(/[~_]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
	}

	/**
	 * Points table from a permalink value: teams joined by "_", fields by "~":
	 * name ~ played ~ won ~ points ~ runs for ~ overs faced ~ runs against ~ overs bowled.
	 */
	function parseTeams(str) {
		if (blank(str)) {
			return [];
		}
		return String(str).split('_').slice(0, TEAMS_MAX).map(function (part, i) {
			var x = part.split('~'), t = {
				name: cleanName(x[0]) || 'Team ' + (i + 1), p: num(int(x[1])), w: num(int(x[2])), pts: num(int(x[3])),
				rf: num(int(x[4])), bf: num(balls(x[5])), ra: num(int(x[6])), ba: num(balls(x[7]))
			};
			t.raw = { p: x[1] || '', w: x[2] || '', pts: x[3] || '', rf: x[4] || '', of: x[5] || '', ra: x[6] || '', oa: x[7] || '' };
			t.ok = t.rf !== null && t.ra !== null && t.bf > 0 && t.ba > 0;
			t.tot = t.ok ? [t.rf, t.bf, t.ra, t.ba] : null;
			t.nrr = t.ok ? nrrText(t.tot) : '–';
			return t;
		});
	}

	/**
	 * Teams in table order: points, then wins when Z is "w" (ICC events), then net run rate.
	 * Teams without numbers go last.
	 */
	function standings(teams, Z) {
		var order = teams.map(function (t, i) {
			return i;
		});
		order.sort(function (i, j) {
			var a = teams[i], b = teams[j];
			var pa = a.pts === null ? -1 : a.pts, pb = b.pts === null ? -1 : b.pts;
			if (pa !== pb) {
				return pb - pa;
			}
			var wa = a.w === null ? -1 : a.w, wb = b.w === null ? -1 : b.w;
			if (Z === 'w' && wa !== wb) {
				return wb - wa;
			}
			if (a.ok !== b.ok) {
				return a.ok ? -1 : 1;
			}
			var c = a.ok ? cmpNrr(b.tot, a.tot) : 0;
			return c || i - j;
		});
		return order;
	}

	/**
	 * Qualification solver. p: { t: teams, y: your team (1-based), v: team to pass, o: next opponent
	 * (1-based, or 0 for a team not in the table), k: "f" bat first or "c" chase, e: your score when
	 * batting first or the opponent's score when chasing, q: overs per side, d: points for a win,
	 * z: "w" when teams level on points are split by wins first (ICC events), otherwise straight
	 * to net run rate (audit F45) }.
	 * Assumes the team to pass does not play again before your match, unless it is your opponent.
	 */
	function solve(p) {
		var teams = parseTeams(p.t), Y = int(p.y), V = int(p.v), O = blank(p.o) ? 0 : int(p.o);
		var Q = int(p.q), E = int(p.e), D = blank(p.d) ? 2 : int(p.d), bat = p.k === 'c' ? 'c' : 'f', Z = p.z === 'w' ? 'w' : '';
		var res = { teams: teams, order: standings(teams, Z), z: Z };
		if (teams.length < 2) {
			res.err = 'Add at least two teams to the points table.';
			return res;
		}
		var me = teams[Y - 1], rv = teams[V - 1];
		if (!me || !rv) {
			res.err = 'Choose your team and the team to pass.';
			return res;
		}
		if (Y === V) {
			res.err = 'Your team and the team to pass must be different.';
			return res;
		}
		if (!me.ok || !rv.ok) {
			var bad = me.ok ? rv : me;
			res.err = score(bad.raw.rf) || score(bad.raw.ra) ? bad.name + ' in the points table: enter runs only, without wickets (98, not 98/6).' :
				'Fill in runs and overs for ' + bad.name + ' in the points table.';
			return res;
		}
		if (isNaN(O) || O === Y || O > teams.length) {
			res.err = 'Choose a different team as the next opponent.';
			return res;
		}
		if (isNaN(Q) || Q < 1 || Q > 50) {
			res.err = 'Overs per side must be between 1 and 50.';
			return res;
		}
		if (isNaN(E) || E > 999) {
			res.err = runsErr(p.e, 'The score', bat === 'f' ? 'Enter the score you expect to make.' : 'Enter the opponent\'s score you will chase.');
			return res;
		}
		if (isNaN(D) || D > 10) {
			res.err = 'Points for a win must be between 0 and 10.';
			return res;
		}
		var vs = O === V, N = Q * 6;
		var steps = [
			me.name + ' now: ' + me.rf + ' runs in ' + overs(me.bf) + ' overs, ' + me.ra + ' conceded in ' + overs(me.ba) + ' overs, NRR ' + me.nrr + '.',
			rv.name + ' now: ' + rv.rf + ' runs in ' + overs(rv.bf) + ' overs, ' + rv.ra + ' conceded in ' + overs(rv.ba) + ' overs, NRR ' + rv.nrr + '.'
		];
		res.me = me.name;
		res.rv = rv.name;
		res.vs = vs;
		res.bat = bat;
		var assume = vs ? 'Your opponent is ' + rv.name + ', so its net run rate changes too.' : 'Assumes ' + rv.name + ' does not play again before your match.';
		res.note = (Z ? 'Level on points: most wins, then net run rate. ' : 'Level on points: net run rate decides. ') + assume;

		if (me.pts !== null && rv.pts !== null) {
			var after = me.pts + D;
			steps.push('Points: a win takes ' + me.name + ' from ' + me.pts + ' to ' + after + '; ' + rv.name + ' has ' + rv.pts + '.');
			if (after !== rv.pts) {
				// Points decide, so the tie-break rule does not apply (audit F52).
				res.note = assume;
				res.kind = after > rv.pts ? 'points' : 'short';
				res.big = after > rv.pts ? 'Any win' : 'Not on points';
				res.line = after > rv.pts ?
					'A win takes ' + me.name + ' to ' + after + ' points, above ' + rv.name + ' on ' + rv.pts + ', so the margin does not matter.' :
					'Even with a win, ' + me.name + ' has ' + after + ' points, behind ' + rv.name + ' on ' + rv.pts + '. Net run rate only separates teams level on points.';
				steps.push(after > rv.pts ? 'More points than ' + rv.name + ', so net run rate is not needed.' : 'Fewer points than ' + rv.name + ', so net run rate cannot help yet.');
				res.steps = steps;
				return res;
			}
			if (Z) {
				if (me.w === null || rv.w === null) {
					res.err = 'Fill in wins for ' + (me.w === null ? me.name : rv.name) + ' in the points table: teams level on points are split by wins first.';
					return res;
				}
				var won = me.w + 1;
				steps.push('Level on points after a win, so wins come next: ' + me.name + ' would have ' + won + ', ' + rv.name + ' has ' + rv.w + '.');
				if (won !== rv.w) {
					res.kind = won > rv.w ? 'points' : 'short';
					res.big = won > rv.w ? 'Any win' : 'Not on wins';
					res.line = won > rv.w ?
						'A win puts ' + me.name + ' level with ' + rv.name + ' on ' + after + ' points but ahead on wins, ' + won + ' to ' + rv.w + ', so the margin does not matter.' :
						'A win puts ' + me.name + ' level with ' + rv.name + ' on ' + after + ' points, but behind on wins, ' + won + ' to ' + rv.w + '. Net run rate only counts when wins are level too.';
					steps.push(won > rv.w ? 'More wins than ' + rv.name + ', so net run rate is not needed.' : 'Fewer wins than ' + rv.name + ', so net run rate cannot help.');
					res.steps = steps;
					return res;
				}
				steps.push('Level on wins too, so net run rate decides.');
			} else {
				steps.push('Level on points after a win, so net run rate decides.');
			}
		}

		// Your runs and balls for and against after the match, and the rival's, as [rf, bf, ra, ba].
		var mine = function (runs, b, opp) {
			return [me.rf + runs, me.bf + b, me.ra + opp, me.ba + N];
		};
		var theirs = function (runs, b, opp) {
			return vs ? [rv.rf + opp, rv.bf + N, rv.ra + runs, rv.ba + b] : rv.tot;
		};
		var above = function (runs, b, opp) {
			return cmpNrr(mine(runs, b, opp), theirs(runs, b, opp)) > 0;
		};

		if (bat === 'f') {
			var ymax = -1;
			for (var y = E - 1; y >= 0; y--) {
				if (above(E, N, y)) {
					ymax = y;
					break;
				}
			}
			steps.push('Batting first, ' + me.name + ' scores ' + E + ' in ' + Q + ' overs. The opponent\'s innings counts as ' + Q + ' overs whether it is bowled out or not.');
			if (ymax < 0) {
				res.kind = 'none';
				res.big = 'Not enough';
				res.line = 'Even bowling the opponent out for 0 would not lift ' + me.name + ' above ' + rv.name + ' on net run rate. Aim for a bigger total.';
				steps.push('Opponent all out for 0: ' + me.name + ' NRR ' + nrrText(mine(E, N, 0)) + ', ' + rv.name + ' ' + nrrText(theirs(E, N, 0)) + '. Still not above.');
			} else {
				res.kind = 'runs';
				res.margin = E - ymax;
				res.limit = ymax;
				res.big = ymax === E - 1 ? 'Any win' : (E - ymax) + ' runs';
				res.line = 'Win by at least ' + (E - ymax) + (E - ymax === 1 ? ' run' : ' runs') + ': hold the opponent to ' + ymax + ' or fewer in ' + Q + ' overs.';
				steps.push('Opponent makes ' + ymax + ': ' + me.name + ' NRR ' + nrrText(mine(E, N, ymax)) + ', ' + rv.name + ' ' + nrrText(theirs(E, N, ymax)) + '. ' + me.name + ' is above.');
				if (ymax < E - 1) {
					steps.push('Opponent makes ' + (ymax + 1) + ': ' + me.name + ' NRR ' + nrrText(mine(E, N, ymax + 1)) + ', ' + rv.name + ' ' + nrrText(theirs(E, N, ymax + 1)) + '. Not above, so ' + ymax + ' is the most the opponent can make.');
				}
			}
		} else {
			var T = E + 1, bmax = 0;
			for (var b = N; b >= 1; b--) {
				if (above(T, b, E)) {
					bmax = b;
					break;
				}
			}
			steps.push('Chasing ' + E + ', ' + me.name + ' needs ' + T + ' to win. The opponent\'s innings counts as ' + Q + ' overs; your chase counts the overs you actually face.');
			if (!bmax) {
				res.kind = 'none';
				res.big = 'Not possible';
				res.line = 'No winning chase of ' + T + ' is fast enough to lift ' + me.name + ' above ' + rv.name + ' on net run rate.';
				steps.push('Even reaching ' + T + ' off the first ball gives ' + me.name + ' ' + nrrText(mine(T, 1, E)) + ' against ' + rv.name + ' ' + nrrText(theirs(T, 1, E)) + '.');
			} else {
				res.kind = 'overs';
				res.within = overs(bmax);
				res.big = bmax === N ? 'Any win' : overs(bmax) + ' overs';
				res.line = 'Reach ' + T + ' within ' + overs(bmax) + ' overs (' + bmax + ' balls) to move above ' + rv.name + '.';
				steps.push('Reaching ' + T + ' in ' + overs(bmax) + ' overs: ' + me.name + ' NRR ' + nrrText(mine(T, bmax, E)) + ', ' + rv.name + ' ' + nrrText(theirs(T, bmax, E)) + '. ' + me.name + ' is above.');
				if (bmax < N) {
					steps.push('One ball slower, ' + overs(bmax + 1) + ' overs: ' + me.name + ' NRR ' + nrrText(mine(T, bmax + 1, E)) + ', ' + rv.name + ' ' + nrrText(theirs(T, bmax + 1, E)) + '. Not above.');
				}
			}
		}
		steps.push('Assumes ' + me.name + ' makes exactly the runs shown. A bigger total or a quicker finish only helps.');
		// Reached only when net run rate decides (audit F117).
		steps.push('Exactly level on net run rate? The competition\'s own rules, such as head-to-head, decide, so this aims to finish above, not level.');
		res.steps = steps;
		return res;
	}

	/**
	 * Run rate calculator. p: { u: "c" chasing or "f" batting first, n: overs per side, t: target,
	 * r: runs so far, o: overs bowled so far, k: wickets lost, optional: 10 ends the innings (audit F115) }.
	 */
	function runRate(p) {
		var chase = p.u !== 'f', Nn = int(p.n), R = int(p.r), B = balls(p.o);
		if (isNaN(Nn) || Nn < 1 || Nn > 50) {
			return { err: 'Overs per side must be between 1 and 50.' };
		}
		var N = Nn * 6, T = int(p.t);
		if (chase && (isNaN(T) || T < 1 || T > 999)) {
			return { err: runsErr(p.t, 'The target', 'Enter the target, the runs needed to win.') };
		}
		if (isNaN(R) || R > 999) {
			return { err: runsErr(p.r, 'Runs scored', 'Enter the runs scored so far.') };
		}
		if (isNaN(B)) {
			return { err: oversErr('Overs bowled so far', p.o, 'Enter the overs bowled so far, like 12.4 for 12 overs and 4 balls.') };
		}
		if (B > N) {
			return { err: 'Overs bowled cannot be more than ' + Nn + ' overs per side.' };
		}
		var K = blank(p.k) ? 0 : int(p.k);
		if (isNaN(K) || K > 10) {
			return { err: 'Wickets lost must be a whole number from 0 to 10.' };
		}
		var left = N - B, crr = B > 0 ? R * 6 / B : 0, lines = [];
		lines.push(['Current run rate', B > 0 ? fxq(R * 6, B, 2) : '–']);
		if (chase) {
			var need = T - R;
			if (need <= 0) {
				return { mode: 'c', state: 'won', label: 'Result', big: 'Won', line: 'The target of ' + T + ' has been reached' + (left ? ' with ' + left + (left === 1 ? ' ball' : ' balls') + ' to spare.' : '.'), lines: lines };
			}
			if (left === 0) {
				return { mode: 'c', state: 'over', label: 'Result', big: need === 1 ? 'Tied' : 'Lost', line: need === 1 ? 'Scores level with no balls left.' : 'No balls left: short by ' + (need - 1) + (need === 2 ? ' run.' : ' runs.'), lines: lines };
			}
			if (K === 10) {
				return { mode: 'c', state: 'over', label: 'Result', big: need === 1 ? 'Tied' : 'Lost', line: need === 1 ? 'All out with the scores level.' : 'All out: short by ' + (need - 1) + (need === 2 ? ' run.' : ' runs.'), lines: lines };
			}
			var rrr = fxq(need * 6, left, 2);
			lines.push(['Runs needed', String(need)]);
			lines.push(['Balls left', left + ' (' + overs(left) + ' overs)']);
			lines.push(['Runs needed per ball', fxq(need, left, 2)]);
			if (B > 0) {
				lines.push(['Required minus current', (need * B >= R * left ? '+' : '') + fxq(6 * (need * B - R * left), left * B, 2) + ' an over']);
			}
			return {
				mode: 'c', state: 'on', label: 'Required run rate', big: rrr, rrr: rrr, crr: B > 0 ? fxq(R * 6, B, 2) : '0.00', need: need, left: left,
				line: 'Need ' + need + (need === 1 ? ' run' : ' runs') + ' off ' + left + (left === 1 ? ' ball' : ' balls') + ' (' + overs(left) + ' overs)', lines: lines
			};
		}
		if (B === 0) {
			return { err: 'Enter at least one ball bowled to project the score.' };
		}
		if (K === 10) {
			return { mode: 'f', state: 'over', label: 'Final score', big: String(R), line: 'All out in ' + overs(B) + ' overs', lines: lines };
		}
		var proj = function (r) {
			return String(Math.floor(R + r * left / 6 + 0.5));
		};
		for (var d = 1; d <= 3; d++) {
			lines.push(['At ' + fxq(R * 6 + d * B, B, 2) + ' an over (+' + d + ')', proj(crr + d)]);
		}
		[6, 8, 10, 12].forEach(function (r) {
			lines.push(['At ' + r + ' an over', proj(r)]);
		});
		return {
			mode: 'f', state: 'on', label: 'Projected score at the current rate', big: proj(crr), crr: fxq(R * 6, B, 2), left: left,
			line: left ? overs(left) + ' overs left at ' + fxq(R * 6, B, 2) + ' an over' : 'Innings complete', lines: lines
		};
	}

	/** A career total such as runs or balls: a whole number up to 999999. */
	function count(s) {
		s = String(s == null ? '' : s).trim();
		return /^\d{1,6}$/.test(s) ? parseInt(s, 10) : NaN;
	}

	/** Career overs such as "1043.2", up to 99999 overs, to balls. NaN if it is not a valid overs figure. */
	function careerBalls(s) {
		s = oversIn(s);
		if (!/^\d{1,5}(\.\d)?$/.test(s)) {
			return NaN;
		}
		var p = s.split('.'), b = p[1] ? parseInt(p[1], 10) : 0;
		return b > 5 ? NaN : parseInt(p[0], 10) * 6 + b;
	}

	/**
	 * Strike rate and batting average. p: { r: runs, b: balls faced, i: innings, o: not outs,
	 * f: fours, x: sixes, g: target strike rate }. Only r and b are needed.
	 */
	function batting(p) {
		var R = count(p.r), B = count(p.b), I = blank(p.i) ? null : count(p.i), O = blank(p.o) ? 0 : count(p.o);
		var F = blank(p.f) ? 0 : count(p.f), X = blank(p.x) ? 0 : count(p.x), G = blank(p.g) ? null : count(p.g);
		if (isNaN(R)) {
			return { err: neg(p.r) ? 'Runs cannot be negative.' : (score(p.r) ? 'Enter runs only, without wickets (98, not 98/6).' : 'Enter the runs scored.'), field: 'r' };
		}
		if (isNaN(B) || B < 1) {
			return { err: 'Enter the balls faced, at least 1.', field: 'b' };
		}
		if (I !== null && isNaN(I)) {
			return { err: 'Innings must be a whole number.', field: 'i' };
		}
		// Runs off balls faced need at least one innings; 0 would read as "never out" (audit F39).
		if (I === 0) {
			return { err: 'Innings must be at least 1, or leave it blank.', field: 'i' };
		}
		if (isNaN(O) || (I !== null && O > I)) {
			return { err: 'Not outs must be a whole number, no more than the innings.', field: 'o' };
		}
		if (isNaN(F) || isNaN(X)) {
			return { err: 'Fours and sixes must be whole numbers.', field: isNaN(F) ? 'f' : 'x' };
		}
		if (F * 4 + X * 6 > R || F + X > B) {
			return { err: 'The fours and sixes add up to more runs or balls than the batter had.', field: 'f' };
		}
		if (G !== null && (isNaN(G) || G < 1 || G > 600)) {
			return { err: 'Target strike rate must be between 1 and 600.', field: 'g' };
		}
		var sr = fxq(R * 100, B, 2), outs = I === null ? null : I - O, avg = outs ? fxq(R, outs, 2) : null, lines = [];
		lines.push(['Batting average', avg !== null ? avg : (I === null ? 'Add innings and not outs' : 'None yet: never out')]);
		lines.push(['Runs per ball', fxq(R, B, 2)]);
		if (I) {
			lines.push(['Runs per innings', fxq(R, I, 2)]);
		}
		if (outs) {
			lines.push(['Balls per dismissal', fxq(B, outs, 1)]);
		}
		if (F + X > 0) {
			lines.push(['Runs in fours and sixes', (F * 4 + X * 6) + ' (' + fxq((F * 4 + X * 6) * 100, R, 1) + '%)']);
			lines.push(['Balls per boundary', fxq(B, F + X, 1)]);
		}
		if (G !== null) {
			// Whole-number sum, so the rounding up is exact in both engines.
			[6, 12, 30].forEach(function (n) {
				var need = Math.max(0, Math.ceil((G * (B + n) - 100 * R) / 100));
				lines.push(['Strike rate ' + G + ' after ' + n + ' more balls', need > 6 * n ? 'Not possible: needs ' + need + ' runs' : need + (need === 1 ? ' run' : ' runs') + ' needed']);
			});
		}
		return {
			label: 'Strike rate', big: sr, sr: sr, avg: avg, outs: outs,
			line: R + (R === 1 ? ' run' : ' runs') + ' off ' + B + (B === 1 ? ' ball' : ' balls') + (avg !== null ? ', average ' + avg + ' (' + outs + (outs === 1 ? ' dismissal)' : ' dismissals)') : ''),
			lines: lines
		};
	}

	/**
	 * Bowling average, economy rate and bowling strike rate. p: { o: overs bowled, r: runs
	 * conceded, k: wickets, d: dot balls }. Only o and r are needed.
	 */
	function bowling(p) {
		var B = careerBalls(p.o), R = count(p.r), K = blank(p.k) ? 0 : count(p.k), D = blank(p.d) ? null : count(p.d);
		if (isNaN(B) || B < 1) {
			return { err: oversErr('Overs bowled', p.o, 'Enter the overs bowled, like 38.4 for 38 overs and 4 balls.'), field: 'o' };
		}
		if (isNaN(R)) {
			return { err: neg(p.r) ? 'Runs cannot be negative.' : (score(p.r) ? 'Enter runs only, without wickets (98, not 98/6).' : 'Enter the runs conceded.'), field: 'r' };
		}
		if (isNaN(K) || K > B) {
			return { err: 'Wickets must be a whole number, no more than the balls bowled.', field: 'k' };
		}
		if (D !== null && (isNaN(D) || D > B)) {
			return { err: 'Dot balls must be a whole number, no more than the balls bowled.', field: 'd' };
		}
		var econ = fxq(R * 6, B, 2), avg = K ? fxq(R, K, 2) : null, sr = K ? fxq(B, K, 1) : null, lines = [];
		lines.push(['Economy rate', econ]);
		lines.push(['Bowling strike rate', sr !== null ? sr : 'None yet: no wickets']);
		lines.push(['Balls bowled', B + ' (' + overs(B) + ' overs)']);
		lines.push(['Runs per ball', fxq(R, B, 2)]);
		if (D !== null) {
			lines.push(['Dot balls', D + ' (' + fxq(D * 100, B, 1) + '%)']);
		}
		return {
			label: K ? 'Bowling average' : 'Economy rate', big: K ? avg : econ, avg: avg, econ: econ, sr: sr,
			line: K + (K === 1 ? ' wicket' : ' wickets') + ' for ' + R + (R === 1 ? ' run' : ' runs') + ' in ' + overs(B) + ' overs' + (K ? ', economy ' + econ : ''),
			lines: lines
		};
	}

	/** Overs and balls converter: { v: overs as typed, j: balls }. */
	function convert(p) {
		var b = balls(p.v), n = int(p.j);
		return {
			ov: isNaN(b) ? '' : b + (b === 1 ? ' ball' : ' balls') + ' (' + fxq(b, 6, 2) + ' overs in decimal)',
			bl: isNaN(n) ? '' : overs(n) + ' overs',
			// Why a typed value gives no answer (audit F58); blank boxes have none.
			ovErr: !isNaN(b) || blank(p.v) ? '' : (neg(p.v) ? 'Overs cannot be negative.' : oversErr('Overs', p.v, 'Write overs like 12.4, for 12 overs and 4 balls.')),
			blErr: !isNaN(n) || blank(p.j) ? '' : (neg(p.j) ? 'Balls cannot be negative.' : 'Balls must be a whole number up to 9999, like 77.')
		};
	}

	return {
		balls: balls, overs: overs, fxq: fxq, nrrText: nrrText, cmpNrr: cmpNrr, calc: calc, parseTeams: parseTeams, standings: standings,
		solve: solve, runRate: runRate, batting: batting, bowling: bowling, convert: convert, cleanName: cleanName, MATCHES_MAX: MATCHES_MAX, TEAMS_MAX: TEAMS_MAX
	};
}));
