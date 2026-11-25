// The plotted.shop poster layout (locked 26 Nov 2026) as code. Pure: takes
// parsed fonts and the cleaned drawing, returns plottable line work. No DOM,
// so the app and the sidecar compose identical sheets.
//
// Every distance is millimetres from the edges of the actual sheet. Only the
// drawing scales, which is what lets one design fit any cut of "A3".
import { outlineCommands, flattenCommands, pathData, advance, centerlineRuns } from './centerline.js';
import { flattenCurves, curvesPath } from './linework.js';
import { plotEstimate } from './plotter.js';

export const TICK = 10, ARM = 5, MARGIN = 20;
export const NAME_SIZE = 17, NAME_FLOOR = 11;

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

// Facts joined by a middle dot, wrapped greedily to the line width.
export function wrapSpecs( parts, size, lineW, em ) {

	const out = [];
	let cur = '';
	for ( const p of parts ) {

		const t = cur ? cur + ' · ' + p : p;
		if ( cur && em( t ) * size > lineW ) { out.push( cur ); cur = p; } else cur = t;

	}
	if ( cur ) out.push( cur );
	return out;

}

// measure: { display( text ), mono( text ) } -> width in em
export function layoutPoster( { W, H, pen, name = '', shortName = '', specs = [] }, measure ) {

	const lineW = W - 2 * MARGIN;
	// small text keeps capitals about five pen-widths tall so a thick pen does not fill them in
	const sp = Math.max( 3.2, 7.1 * pen ), sg = Math.max( 2.8, 6.4 * pen ), ix = Math.max( 4, 7.1 * pen );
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

const f = n => + n.toFixed( 3 );
const flat = run => run.flatMap( p => [ p[ 0 ], p[ 1 ] ] );
const polyPath = p => { let d = `M${ f( p[ 0 ] ) } ${ f( p[ 1 ] ) }`; for ( let i = 2; i < p.length; i += 2 ) d += `L${ f( p[ i ] ) } ${ f( p[ i + 1 ] ) }`; return d; };

// poster: { sheet: [ W, H ], pen, name, shortName, index, category, specs: [], signature?, ink? }
// fonts:  { display, mono } parsed opentype fonts
// art:    cleaned stroke paths (arrays of cubics, any units, +y down) or null
// Returns { svg, polys, stats, layout }. polys are flat [x, y, ...] strokes in mm.
export function composePoster( poster, fonts, art ) {

	const [ W, H ] = poster.sheet, pen = poster.pen, M = MARGIN, T = TICK, A = ARM;
	const mono = t => advance( fonts.mono, t, 1 );
	const L = layoutPoster( { W, H, pen, name: poster.name, shortName: poster.shortName, specs: poster.specs || [] }, { display: t => advance( fonts.display, t, 1 ), mono } );
	const groups = { art: { d: [], polys: [] }, frame: { d: [], polys: [] }, name: { d: [], polys: [] }, text: { d: [], polys: [] } };
	const line = ( g, ...pts ) => { g.polys.push( pts ); g.d.push( polyPath( pts ) ); };
	const text = ( t, size, x, y, alignRight ) => {

		if ( ! t ) return;
		const x0 = alignRight ? x - mono( t ) * size : x;
		for ( const run of centerlineRuns( fonts.mono, 'poster-mono', t, size ) ) line( groups.text, ...run.flatMap( p => [ p[ 0 ] + x0, p[ 1 ] + y ] ) );

	};

	// corner ticks sit outside the content, like crop marks; one rule heads the label strip
	line( groups.frame, T, T + A, T, T, T + A, T );
	line( groups.frame, W - T - A, T, W - T, T, W - T, T + A );
	line( groups.frame, W - T, H - T - A, W - T, H - T, W - T - A, H - T );
	line( groups.frame, T + A, H - T, T, H - T, T, H - T - A );
	line( groups.frame, M, L.rule, W - M, L.rule );

	if ( art && art.length ) {

		// two passes: a rough box from control points sets the tolerance for the exact one
		let x0 = Infinity, y0 = Infinity, x1 = - Infinity, y1 = - Infinity;
		const grow = ( x, y ) => { x0 = Math.min( x0, x ); x1 = Math.max( x1, x ); y0 = Math.min( y0, y ); y1 = Math.max( y1, y ); };
		for ( const path of art ) for ( const c of path ) for ( const p of c ) grow( p[ 0 ], p[ 1 ] );
		const tol = Math.max( x1 - x0, y1 - y0 ) / 4000 || 1e-6;
		x0 = y0 = Infinity; x1 = y1 = - Infinity;
		for ( const path of art ) { const p = flattenCurves( path, tol ); for ( let i = 0; i < p.length; i += 2 ) grow( p[ i ], p[ i + 1 ] ); }
		const s = Math.min( L.lineW / ( x1 - x0 || 1 ), ( L.artBot - L.artTop ) / ( y1 - y0 || 1 ) );
		const ox = W / 2 - ( x0 + x1 ) / 2 * s, oy = ( L.artTop + L.artBot ) / 2 - ( y0 + y1 ) / 2 * s;
		// keep shared point objects shared: curvesPath recognises straight cubics by identity
		const moved = new Map();
		const move = p => { let q = moved.get( p ); if ( ! q ) moved.set( p, q = [ p[ 0 ] * s + ox, p[ 1 ] * s + oy ] ); return q; };
		const placed = art.map( path => path.map( c => c.map( move ) ) );
		groups.art.d.push( curvesPath( placed, 0, 0 ) );
		for ( const path of placed ) groups.art.polys.push( flattenCurves( path, 0.02 ) );
		L.artScale = s;

	}

	L.name.lines.forEach( ( t, k ) => {

		const commands = outlineCommands( fonts.display, t, L.name.size, M, L.nameFirst + k * L.lh );
		groups.name.d.push( pathData( { commands } ) );
		groups.name.polys.push( ...flattenCommands( commands, 0.02 ) );

	} );
	text( poster.index, L.ix, M, L.ixBase );
	text( poster.category, L.ix, W - M, L.ixBase, true );
	L.specs.forEach( ( t, k ) => text( t, L.sp, M, L.specFirst + k * L.sp * 1.5 ) );
	text( 'plotted.shop', L.sp * 1.1, W - M, L.foot, true );

	const all = () => Object.values( groups ).flatMap( g => g.polys );
	// the signature states the sheet's own numbers, counted before it is added
	const before = plotEstimate( all(), 1 );
	const signature = poster.signature || `Pen on paper · ${ before.strokes.toLocaleString( 'en-US' ) } strokes · ${ Math.max( 1, Math.round( before.penDownMm / 1000 ) ) } m of ink`;
	text( signature, L.sg, M, L.foot );

	const polys = all();
	const body = Object.entries( groups ).map( ( [ id, g ] ) => g.d.length ? `  <path id="${ id }" d="${ g.d.join( '' ) }"/>\n` : '' ).join( '' );
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ f( W ) }mm" height="${ f( H ) }mm" viewBox="0 0 ${ f( W ) } ${ f( H ) }" fill="none" stroke="${ poster.ink || '#ffffff' }" stroke-width="${ pen }" stroke-linecap="round" stroke-linejoin="round">\n${ body }</svg>\n`;
	return { svg, polys, stats: plotEstimate( polys, 1 ), layout: L, signature };

}
