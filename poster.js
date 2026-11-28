// The plotted.shop poster layout (locked 26 Nov 2026) as code. Pure: takes
// parsed fonts and the cleaned drawing, returns plottable line work. No DOM,
// so the app and the sidecar compose identical sheets.
//
// Every distance is millimetres from the edges of the actual sheet. Only the
// drawing scales, which is what lets one design fit any cut of "A3".
import { outlineCommands, flattenCommands, advance, centerlineRuns } from './centerline.js';
import { flattenCurves, curvesPath } from './linework.js';
import { plotEstimate } from './plotter.js';

export const TICK = 10, ARM = 5, MARGIN = 20;
export const NAME_SIZE = 17, NAME_FLOOR = 11;
export const VIEW_GAP = 10; // mm between views on a multi-view sheet

// The four-step name rule. em( text ) is the width of text in em of the display
// face. Returns null when even two scaled lines would drop below the floor.
// Lettering is set exactly as typed: the name in title case, facts in sentence
// case. All-capitals read as too futuristic and were dropped on 26 Nov 2026.
export function fitName( name, lineW, em ) {

	const words = name.trim().split( /\s+/ ).filter( Boolean );
	if ( ! words.length ) return { lines: [], size: NAME_SIZE, step: 0, rule: 'no name' };
	const U = em;
	if ( U( words.join( ' ' ) ) * NAME_SIZE <= lineW ) return { lines: [ words.join( ' ' ) ], size: NAME_SIZE, step: 1, rule: `one line at ${ NAME_SIZE } mm` };
	let best = null;
	for ( let i = 1; i < words.length; i ++ ) {

		const a = words.slice( 0, i ).join( ' ' ), b = words.slice( i ).join( ' ' ), m = Math.max( U( a ), U( b ) );
		if ( ! best || m < best.m ) best = { a, b, m };

	}
	if ( best ) {

		const size = Math.min( NAME_SIZE, lineW / best.m );
		if ( size >= NAME_FLOOR ) return { lines: [ best.a, best.b ], size, step: size < NAME_SIZE ? 3 : 2, rule: size < NAME_SIZE ? `two lines, scaled to ${ size.toFixed( 1 ) } mm` : `two lines at ${ NAME_SIZE } mm` };

	}
	return null;

}

// Facts joined by a middle dot. Wrapped greedily to learn how few lines are needed,
// then again as narrow as that many lines allow, so no line is left with one stray fact.
export function wrapSpecs( parts, size, lineW, em ) {

	const wrap = max => {

		const out = [];
		let cur = '';
		for ( const p of parts ) {

			const t = cur ? cur + ' · ' + p : p;
			if ( cur && em( t ) * size > max ) { out.push( cur ); cur = p; } else cur = t;

		}
		if ( cur ) out.push( cur );
		return out;

	};
	let best = wrap( lineW ), width = lineW;
	for ( let i = 0; best.length > 1 && i < parts.length; i ++ ) for ( let j = i + 1; j <= parts.length; j ++ ) {

		const w = em( parts.slice( i, j ).join( ' · ' ) ) * size, lines = w < width ? wrap( w ) : [];
		if ( lines.length === best.length ) { best = lines; width = w; }

	}
	return best;

}

// measure: { display( text ), mono( text ) } -> width in em
export function layoutPoster( { W, H, pen, name = '', shortName = '', specs = [] }, measure ) {

	const lineW = W - 2 * MARGIN;
	// Small text leaves about a pen-width of clear space inside an e and between the stems
	// of an m. The first rule (7.1 x pen) left half that, and a marker plot filled them in.
	const sp = Math.max( 3.4, 9.5 * pen ), sg = Math.max( 3, 8.5 * pen ), ix = Math.max( 4, 9.5 * pen );
	let nm = fitName( name, lineW, measure.display ), extra = null;
	if ( ! nm && shortName && shortName !== name ) {

		nm = fitName( shortName, lineW, measure.display );
		if ( nm ) { extra = name.trim(); nm.step = 4; nm.rule = 'short name; full name moves to the spec line'; }

	}
	if ( ! nm ) {

		const size = lineW / measure.display( name.trim() );
		nm = { lines: [ name.trim() ], size, step: 3, rule: `one line, scaled to ${ size.toFixed( 1 ) } mm` };

	}
	const lines = wrapSpecs( ( extra ? [ extra ] : [] ).concat( specs ), sp, lineW, measure.mono );
	const foot = H - MARGIN, specLast = foot - sg * 1.3 - 5, specFirst = specLast - ( lines.length - 1 ) * sp * 1.5;
	const nameLast = lines.length ? specFirst - sp * 0.75 - 6 : specLast, lh = nm.size * 1.06, nameFirst = nameLast - ( nm.lines.length - 1 ) * lh;
	const stripTop = nm.lines.length ? nameFirst - nm.size * 0.73 : lines.length ? specFirst - sp * 0.75 : foot - sg;
	const rule = stripTop - 8, ixBase = MARGIN + ix * 0.72;
	return { W, H, lineW, sp, sg, ix, name: nm, specs: lines, foot, specFirst, nameFirst, lh, rule, ixBase, artTop: ixBase + 8, artBot: rule - 8 };

}

// Arrange several views at one shared scale, in the order given. Every way of
// breaking the sequence into rows is tried, and every way into columns; the
// arrangement that lets the drawing be largest wins. This is what lets one
// model be offered as a one, two, three or four view sheet with little waste.
// boxes: [ { w, h } ] in model units. cap: mm kept under each view for a label.
// Returns { scale (mm per unit), rects: [ { x, y, w, h, labelY } ], rows, groups }.
export function packViews( boxes, W, H, gap = VIEW_GAP, cap = 0 ) {

	const n = boxes.length;
	let best = null;
	for ( let mask = 0; mask < 1 << Math.max( 0, n - 1 ); mask ++ ) {

		const groups = [ [ 0 ] ]; // bit i set = start a new group after view i
		for ( let i = 1; i < n; i ++ ) { if ( mask >> ( i - 1 ) & 1 ) groups.push( [ i ] ); else groups.at( - 1 ).push( i ); }
		for ( const rows of [ true, false ] ) {

			// rows: each group runs across and groups stack down. columns: the reverse.
			let scale = Infinity, cross = 0;
			for ( const g of groups ) {

				const along = g.reduce( ( t, i ) => t + ( rows ? boxes[ i ].w : boxes[ i ].h ), 0 );
				scale = Math.min( scale, ( ( rows ? W : H ) - ( g.length - 1 ) * gap - ( rows ? 0 : g.length * cap ) ) / along );
				cross += Math.max( ...g.map( i => rows ? boxes[ i ].h : boxes[ i ].w ) );

			}
			scale = Math.min( scale, ( ( rows ? H : W ) - ( groups.length - 1 ) * gap - ( rows ? groups.length * cap : 0 ) ) / cross );
			if ( scale > 0 && ( ! best || scale > best.scale * ( 1 + 1e-9 ) ) ) best = { scale, groups, rows };

		}

	}
	if ( ! best ) return { scale: 0, rects: [], rows: true, groups: [] };
	// centre the block in the box, and each view within its row or column
	const { scale, groups, rows } = best, rects = [];
	const size = i => [ boxes[ i ].w * scale, boxes[ i ].h * scale ];
	const thick = groups.map( g => Math.max( ...g.map( i => size( i )[ rows ? 1 : 0 ] ) ) );
	let across = ( ( rows ? H : W ) - thick.reduce( ( a, b ) => a + b, 0 ) - ( groups.length - 1 ) * gap - ( rows ? groups.length * cap : 0 ) ) / 2;
	groups.forEach( ( g, k ) => {

		const run = g.reduce( ( t, i ) => t + size( i )[ rows ? 0 : 1 ], 0 ) + ( g.length - 1 ) * gap + ( rows ? 0 : g.length * cap );
		let along = ( ( rows ? W : H ) - run ) / 2;
		for ( const i of g ) {

			const [ w, h ] = size( i );
			if ( rows ) rects[ i ] = { x: along, y: across + ( thick[ k ] - h ) / 2, w, h, labelY: across + thick[ k ] + cap * 0.8 };
			else rects[ i ] = { x: across + ( thick[ k ] - w ) / 2, y: along, w, h, labelY: along + h + cap * 0.8 };
			along += ( rows ? w : h + cap ) + gap;

		}
		across += thick[ k ] + gap + ( rows ? cap : 0 );

	} );
	return { scale, rects, rows, groups };

}

// exact bounds of a view's strokes; a rough pass sets the tolerance for the fine one
function strokeBounds( curves ) {

	let x0 = Infinity, y0 = Infinity, x1 = - Infinity, y1 = - Infinity;
	const grow = ( x, y ) => { x0 = Math.min( x0, x ); x1 = Math.max( x1, x ); y0 = Math.min( y0, y ); y1 = Math.max( y1, y ); };
	for ( const path of curves ) for ( const c of path ) for ( const p of c ) grow( p[ 0 ], p[ 1 ] );
	const tol = Math.max( x1 - x0, y1 - y0 ) / 4000 || 1e-6;
	x0 = y0 = Infinity; x1 = y1 = - Infinity;
	for ( const path of curves ) { const p = flattenCurves( path, tol ); for ( let i = 0; i < p.length; i += 2 ) grow( p[ i ], p[ i + 1 ] ); }
	return { x0, y0, w: x1 - x0 || 1, h: y1 - y0 || 1 };

}

const f = n => + n.toFixed( 3 );
const flat = run => run.flatMap( p => [ p[ 0 ], p[ 1 ] ] );
// A pen lands a moment after it is told to, so the first millimetre or so of a stroke
// can go missing, and a small letter stroke is mostly first millimetre. So lettering
// never relies on its start: a loop runs on past its own beginning, and an open stroke
// starts a little way in, runs back to its true start, then draws forward.
export const LEAD = 1.5; // mm
export const PAUSE = '! Check the four corners, then Resume';
export function lead( pts ) {

	const n = pts.length, head = [];
	let left = LEAD;
	for ( let i = 2; i < n && left > 0; i += 2 ) {

		const dx = pts[ i ] - pts[ i - 2 ], dy = pts[ i + 1 ] - pts[ i - 1 ], d = Math.hypot( dx, dy );
		if ( ! d ) continue;
		const t = Math.min( 1, left / d );
		head.push( pts[ i - 2 ] + dx * t, pts[ i - 1 ] + dy * t );
		left -= d;

	}
	if ( n > 4 && pts[ 0 ] === pts[ n - 2 ] && pts[ 1 ] === pts[ n - 1 ] ) return [ ...pts, ...head ];
	const back = [];
	for ( let i = head.length - 2; i >= 0; i -= 2 ) back.push( head[ i ], head[ i + 1 ] );
	return [ ...back, ...pts ];

}

const polyPath = p => { let d = `M${ f( p[ 0 ] ) } ${ f( p[ 1 ] ) }`; for ( let i = 2; i < p.length; i += 2 ) d += `L${ f( p[ i ] ) } ${ f( p[ i + 1 ] ) }`; return d; };

// poster: { sheet: [ a, b ], orientation?, pen, name, shortName, index, category, specs: [], signature?, ink? }
// fonts:  { display, mono } parsed opentype fonts
// views:  [ { curves, name?, label?, scale? } ] cleaned stroke paths per view (arrays of
//         cubics, model units, +y down), in reading order
// Returns { svg, polys, stats, layout, sheet, arrangement, layers }. polys are flat [x, y, ...] strokes in mm.
// In the svg each view is its own named layer (a top-level group, as Inkscape and
// plotter tools read them). Names are numbered in plotting order: "1 Corners" (the four
// ticks, a check that the pen reaches every corner), a pause, "2 Side", "3 Front",
// and last "4 Lettering".
export function composePoster( poster, fonts, views = [] ) {

	const pen = poster.pen, M = MARGIN, T = TICK, A = ARM;
	const mono = t => advance( fonts.mono, t, 1 );
	const drawn = views.filter( v => v.curves && v.curves.length ).map( v => ( { ...v, ...strokeBounds( v.curves ), k: v.scale ?? 1 } ) );
	const boxes = drawn.map( v => ( { w: v.w * v.k, h: v.h * v.k } ) ), labelled = drawn.some( v => v.label );

	// Which way round the card goes. 'auto' lays the sheet both ways and keeps the
	// one where the drawing comes out larger; with no orientation the sheet is used as given.
	const [ a, b ] = poster.sheet, short = Math.min( a, b ), long = Math.max( a, b );
	const sheets = poster.orientation === 'auto' ? [ [ short, long ], [ long, short ] ] : poster.orientation === 'portrait' ? [ [ short, long ] ] : poster.orientation === 'landscape' ? [ [ long, short ] ] : [ [ a, b ] ];
	let L, pack;
	for ( const [ w, h ] of sheets ) {

		const l = layoutPoster( { W: w, H: h, pen, name: poster.name, shortName: poster.shortName, specs: poster.specs || [] }, { display: t => advance( fonts.display, t, 1 ), mono } );
		const p = packViews( boxes, l.lineW, l.artBot - l.artTop, VIEW_GAP, labelled ? l.sg + 4 : 0 );
		if ( ! L || p.scale > pack.scale ) { L = l; pack = p; }

	}
	const W = L.W, H = L.H;
	const corners = { d: [], polys: [] }, groups = { rule: { d: [], polys: [] }, name: { d: [], polys: [] }, text: { d: [], polys: [] } }, layers = [];
	const stroke = ( g, pts ) => { pts = lead( pts ); g.polys.push( pts ); g.d.push( polyPath( pts ) ); };
	const line = ( g, ...pts ) => stroke( g, pts );
	const text = ( t, size, x, y, alignRight, g = groups.text ) => {

		if ( ! t ) return;
		const x0 = alignRight ? x - mono( t ) * size : x;
		for ( const run of centerlineRuns( fonts.mono, 'poster-mono', t, size ) ) line( g, ...run.flatMap( p => [ p[ 0 ] + x0, p[ 1 ] + y ] ) );

	};

	// corner ticks sit outside the content, like crop marks; one rule heads the label strip
	// The ticks are plotted first, as a check: they touch all four corners of the sheet, so
	// a pen that is not reaching the paper somewhere shows up before the drawing starts.
	// They end at the top left, by the plotter's home, so the arm is clear of the sheet.
	line( corners, W - T - A, T, W - T, T, W - T, T + A );
	line( corners, W - T, H - T - A, W - T, H - T, W - T - A, H - T );
	line( corners, T + A, H - T, T, H - T, T, H - T - A );
	line( corners, T, T + A, T, T, T + A, T );
	line( groups.rule, M, L.rule, W - M, L.rule );

	drawn.forEach( ( v, n ) => {

		const g = { name: v.name || v.label || 'View', d: [], polys: [] }; // the layer number tells unnamed views apart
		layers.push( g );
		const r = pack.rects[ n ], k = pack.scale * v.k, ox = M + r.x - v.x0 * k, oy = L.artTop + r.y - v.y0 * k;
		// keep shared point objects shared: curvesPath recognises straight cubics by identity
		const moved = new Map();
		const move = p => { let q = moved.get( p ); if ( ! q ) moved.set( p, q = [ p[ 0 ] * k + ox, p[ 1 ] * k + oy ] ); return q; };
		const placed = v.curves.map( path => path.map( c => c.map( move ) ) );
		g.d.push( curvesPath( placed, 0, 0 ) );
		for ( const path of placed ) g.polys.push( flattenCurves( path, 0.02 ) );
		text( v.label, L.sg, M + r.x, L.artTop + r.labelY, false, g ); // a label travels with its view

	} );
	L.artScale = pack.scale;

	L.name.lines.forEach( ( t, k ) => {

		const commands = outlineCommands( fonts.display, t, L.name.size, M, L.nameFirst + k * L.lh );
		for ( const contour of flattenCommands( commands, 0.02 ) ) stroke( groups.name, contour );

	} );
	text( poster.index, L.ix, M, L.ixBase );
	text( poster.category, L.ix, W - M, L.ixBase, true );
	L.specs.forEach( ( t, k ) => text( t, L.sp, M, L.specFirst + k * L.sp * 1.5 ) );
	text( 'plotted.shop', L.sp * 1.1, W - M, L.foot, true );

	const all = () => [ corners, ...layers, ...Object.values( groups ) ].flatMap( g => g.polys );
	// the signature states the sheet's own numbers, counted before it is added
	const before = plotEstimate( all(), 1 );
	const signature = poster.signature || `Pen on paper · ${ before.strokes.toLocaleString( 'en-US' ) } strokes · ${ Math.max( 1, Math.round( before.penDownMm / 1000 ) ) } m of ink`;
	// the signature shares its line with the mark; a long one shrinks rather than run into it
	text( signature, Math.min( L.sg, ( L.lineW - mono( 'plotted.shop' ) * L.sp * 1.1 - 8 ) / mono( signature ) ), M, L.foot );

	const polys = all();
	const esc = s => s.replace( /[&<>"]/g, c => `&#${ c.charCodeAt( 0 ) };` );
	const layer = ( id, label, inner ) => `  <g id="${ id }" inkscape:groupmode="layer" inkscape:label="${ esc( label ) }">\n${ inner }  </g>\n`;
	// Layer names start with a number: AxiDraw plots a single layer by that number. A name
	// that starts with "!" and has no number makes AxiDraw pause there in a full plot (pen
	// up, to be resumed), and is passed over when one layer is plotted by number.
	const labels = [ 'Corners', ...layers.map( g => g.name ), 'Lettering' ].map( ( t, n ) => `${ n + 1 } ${ t }` );
	labels.splice( 1, 0, PAUSE );
	const body = layer( 'corners', labels[ 0 ], `    <path d="${ corners.d.join( '' ) }"/>\n` ) + layer( 'pause', PAUSE, '' )
		+ layers.map( ( g, n ) => layer( `view-${ n + 1 }`, labels[ n + 2 ], `    <path d="${ g.d.join( '' ) }"/>\n` ) ).join( '' )
		+ layer( 'lettering', labels.at( - 1 ), Object.entries( groups ).map( ( [ id, g ] ) => g.d.length ? `    <path id="${ id }" d="${ g.d.join( '' ) }"/>\n` : '' ).join( '' ) );
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${ f( W ) }mm" height="${ f( H ) }mm" viewBox="0 0 ${ f( W ) } ${ f( H ) }" fill="none" stroke="${ poster.ink || '#ffffff' }" stroke-width="${ pen }" stroke-linecap="round" stroke-linejoin="round">\n${ body }</svg>\n`;
	return { svg, polys, stats: plotEstimate( polys, 1 ), layout: L, signature, sheet: [ W, H ], arrangement: { by: pack.rows ? 'rows' : 'columns', groups: pack.groups.map( g => g.length ) }, layers: labels };

}

// A card to plot once for each kind of pen, on an offcut of the real stock, to find
// the width to enter as the pen width. Each row is one width: twin lines that far
// apart, then lettering at the size that width gets. A pen's width is the first row
// where paper shows between the twin lines; the lettering beside it shows whether
// text at that setting reads cleanly. Returns { svg, polys, sheet }, in mm.
export const PEN_TEST = { widths: [ 0.3, 0.4, 0.5, 0.6, 0.7, 0.8 ], sheet: [ 148, 105 ], gauge: 20 };
export function penTestCard( fonts ) {

	const [ W, H ] = PEN_TEST.sheet, polys = [];
	const text = ( t, size, x, y ) => { for ( const run of centerlineRuns( fonts.mono, 'poster-mono', t, size ) ) polys.push( lead( run.flatMap( p => [ p[ 0 ] + x, p[ 1 ] + y ] ) ) ); };
	let y = 16;
	for ( const w of PEN_TEST.widths ) {

		const size = layoutPoster( { W, H, pen: w }, { display: () => 0, mono: () => 0 } ).sp;
		text( w.toFixed( 1 ), 7, 10, y );                                 // the row's label, large enough for any pen
		for ( const dy of [ - w / 2, w / 2 ] ) polys.push( lead( [ 28, y - 2.5 + dy, 28 + PEN_TEST.gauge, y - 2.5 + dy ] ) );
		text( 'Heat 1,400 \u00b0C km', size, 54, y );
		y += Math.max( 11, size * 1.7 );

	}
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ W }mm" height="${ H }mm" viewBox="0 0 ${ W } ${ H }" fill="none" stroke="#000000" stroke-width="0.3" stroke-linecap="round" stroke-linejoin="round">\n  <path d="${ polys.map( polyPath ).join( '' ) }"/>\n</svg>\n`;
	return { svg, polys, sheet: [ W, H ] };

}
