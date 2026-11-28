// node --test poster.test.js
import assert from 'node:assert/strict';
import { fitName, wrapSpecs, layoutPoster, composePoster, packViews, penTestCard, PEN_TEST, lead, LEAD, PAUSE, MARGIN, TICK, ARM, NAME_SIZE, VIEW_GAP } from './poster.js';

// every character 0.8 em wide in the display face, 0.6 in the mono
const em = t => t.length * 0.8, mono = t => t.length * 0.6, measure = { display: em, mono };

// the four steps of the name rule, on an A3 line (257 mm)
assert.deepEqual( fitName( 'Hubble', 257, em ).lines, [ 'Hubble' ] );
assert.equal( fitName( 'Hubble', 257, em ).step, 1 );
const two = fitName( 'James Webb Space Telescope', 257, em );
assert.deepEqual( two.lines, [ 'James Webb', 'Space Telescope' ], 'breaks where the lines are most even' );
assert.equal( two.step, 2 ); assert.equal( two.size, NAME_SIZE );
const scaled = fitName( 'Hindustan Aeronautics Limited Tejas Mark', 257, em );
assert.equal( scaled.step, 3 ); assert( scaled.size < NAME_SIZE && scaled.size >= 11 );
assert.equal( fitName( 'Indian Space Research Organisation Chandrayaan Lander and Rover Mission', 257, em ), null, 'too long: caller falls back to the short name' );
const fallback = layoutPoster( { W: 297, H: 420, pen: 0.3, name: 'Indian Space Research Organisation Chandrayaan Lander and Rover Mission', shortName: 'Chandrayaan-3', specs: [ 'Landed 2023' ] }, measure );
assert.equal( fallback.name.step, 4 );
assert.deepEqual( fallback.name.lines, [ 'Chandrayaan-3' ] );
assert( fallback.specs.join( ' ' ).startsWith( 'Indian Space Research' ), 'full name leads the spec line' );
assert.deepEqual( layoutPoster( { W: 297, H: 420, pen: 0.3, name: 'Hubble', specs: [ 'Mirror 2.4 m', 'Orbit 540 km' ] }, measure ).specs, [ 'Mirror 2.4 m · Orbit 540 km' ], 'facts keep the case they were typed in' );

assert.deepEqual( wrapSpecs( [ 'AAAA', 'BBBB', 'CCCC' ], 10, 70, mono ), [ 'AAAA', 'BBBB', 'CCCC' ].reduce( ( o, p ) => { const t = o.at( - 1 ) ? o.at( - 1 ) + ' · ' + p : p; if ( o.length && mono( t ) * 10 <= 70 ) o[ o.length - 1 ] = t; else o.push( p ); return o; }, [] ) );

// small text follows the pen; the strip keeps its distance from the bottom edge on any sheet
const fine = layoutPoster( { W: 297, H: 420, pen: 0.3, name: 'Hubble', specs: [ 'A 1' ] }, measure );
const bold = layoutPoster( { W: 297, H: 420, pen: 0.8, name: 'Hubble', specs: [ 'A 1' ] }, measure );
assert.equal( fine.sp, 3.4 ); assert( Math.abs( bold.sp - 7.6 ) < 1e-9 );
const big = layoutPoster( { W: 330, H: 483, pen: 0.3, name: 'Hubble', specs: [ 'A 1' ] }, measure );
assert.equal( big.H - big.rule, fine.H - fine.rule, 'label strip is anchored to the bottom edge' );
assert.equal( big.ixBase, fine.ixBase, 'index is anchored to the top edge' );
assert( big.artBot - big.artTop > fine.artBot - fine.artTop, 'only the drawing box grows' );

// compose with a stub font: a bar glyph, 0.6 em advance
const glyph = { advanceWidth: 600, getPath: ( x, y, fs ) => { const k = fs / 1000; return { commands: [ { type: 'M', x: x + 100 * k, y: y - 700 * k }, { type: 'L', x: x + 300 * k, y: y - 700 * k }, { type: 'L', x: x + 300 * k, y }, { type: 'L', x: x + 100 * k, y }, { type: 'Z' } ] }; } };
const font = { unitsPerEm: 1000, getKerningValue: () => 0, charToGlyph: () => glyph };
const square = [ [ [ 0, 0 ], [ 0, 0 ], [ 50, 0 ], [ 50, 0 ] ], [ [ 50, 0 ], [ 50, 0 ], [ 50, 100 ], [ 50, 100 ] ] ].map( ( c ) => [ c[ 0 ], c[ 0 ], c[ 2 ], c[ 2 ] ] );
for ( const [ W, H ] of [ [ 297, 420 ], [ 279, 432 ], [ 330, 483 ] ] ) for ( const pen of [ 0.3, 0.8 ] ) {

	const { svg, polys, stats, layout } = composePoster( { sheet: [ W, H ], pen, name: 'James Webb Space Telescope', shortName: 'James Webb', index: 'PS-004', category: 'SPACE 04/05', specs: [ 'Mirror 6.5 m', 'Mass 6,161 kg' ] }, { display: font, mono: font }, [ { curves: [ square ] } ] );
	assert( svg.includes( `width="${ W }mm"` ) && ! svg.includes( 'NaN' ) && ! svg.includes( '<text' ) && ! svg.includes( '<image' ), 'plottable: paths only' );
	let ticks = 0;
	for ( const p of polys ) {

		const xs = p.filter( ( _, i ) => i % 2 === 0 ), ys = p.filter( ( _, i ) => i % 2 === 1 );
		const inContent = Math.min( ...xs ) >= MARGIN - 1e-6 && Math.max( ...xs ) <= W - MARGIN + 1e-6 && Math.min( ...ys ) >= MARGIN - 1e-6 && Math.max( ...ys ) <= H - MARGIN + 1e-6;
		if ( inContent ) continue;
		// anything outside the content box must be a corner tick, inside the tick zone
		ticks ++;
		assert( xs.every( x => x <= TICK + ARM + 1e-6 || x >= W - TICK - ARM - 1e-6 ) && ys.every( y => y <= TICK + ARM + 1e-6 || y >= H - TICK - ARM - 1e-6 ), `only ticks leave the content box (${ W }x${ H }, pen ${ pen })` );

	}
	assert.equal( ticks, 4, 'four corner ticks' );
	assert( stats.strokes === polys.length && stats.penDownMm > 0 );
	assert( layout.artScale > 1, 'the drawing is scaled up to fill its box' );

}

// --- several views on one sheet ---
// every arrangement keeps views inside the box, apart by the gap, and at one scale
const inside = ( r, W, H ) => r.x >= - 1e-6 && r.y >= - 1e-6 && r.x + r.w <= W + 1e-6 && r.y + r.h <= H + 1e-6;
const apart = ( p, q ) => p.x + p.w + VIEW_GAP <= q.x + 1e-6 || q.x + q.w + VIEW_GAP <= p.x + 1e-6 || p.y + p.h + VIEW_GAP <= q.y + 1e-6 || q.y + q.h + VIEW_GAP <= p.y + 1e-6;
const side = { w: 4.5, h: 1.3 }, end = { w: 1.9, h: 1.3 }, plan = { w: 4.5, h: 1.9 };
for ( const boxes of [ [ side ], [ end, end ], [ side, plan ], [ side, plan, end ], [ side, side, end, end ], [ side, plan, end, end, side, plan ] ] ) for ( const [ W, H ] of [ [ 257, 290 ], [ 380, 170 ] ] ) {

	const p = packViews( boxes, W, H );
	assert.equal( p.rects.length, boxes.length );
	p.rects.forEach( ( r, i ) => { assert( inside( r, W, H ), 'view stays in the drawing box' ); assert( Math.abs( r.w / boxes[ i ].w - p.scale ) < 1e-9 && Math.abs( r.h / boxes[ i ].h - p.scale ) < 1e-9, 'one scale for every view' ); } );
	for ( let i = 0; i < boxes.length; i ++ ) for ( let j = i + 1; j < boxes.length; j ++ ) assert( apart( p.rects[ i ], p.rects[ j ] ), 'views keep the gap' );

}
// the car sheet Drawscape sells: two side views stacked, front and rear sharing a row
const four = packViews( [ side, side, end, end ], 257, 290 );
assert.equal( four.rows, true ); assert.deepEqual( four.groups, [ [ 0 ], [ 1 ], [ 2, 3 ] ] );
// two end views: stacked on a tall box, side by side on a wide one
const tall = packViews( [ end, end ], 257, 290 );
assert( ( tall.rows && tall.groups.length === 2 ) || ( ! tall.rows && tall.groups.length === 1 ), 'stacked in portrait' );
assert( Math.abs( tall.rects[ 0 ].x - tall.rects[ 1 ].x ) < 1e-9 && tall.rects[ 1 ].y > tall.rects[ 0 ].y, 'one above the other' );
const wide = packViews( [ end, end ], 380, 170 );
assert( ( wide.rows && wide.groups.length === 1 ) || ( ! wide.rows && wide.groups.length === 2 ), 'side by side in landscape' );
assert( Math.abs( wide.rects[ 0 ].y - wide.rects[ 1 ].y ) < 1e-9 && wide.rects[ 1 ].x > wide.rects[ 0 ].x, 'next to each other' );
// where height is the limit, a label under the view makes the drawing a little smaller
assert( packViews( [ end ], 300, 100, VIEW_GAP, 7 ).scale < packViews( [ end ], 300, 100 ).scale );
assert.equal( packViews( [ side, plan ], 257, 290, VIEW_GAP, 7 ).scale, packViews( [ side, plan ], 257, 290 ).scale, 'and costs nothing where width is the limit' );
// a view marked scale 0.5 is drawn at half the size of its neighbours
const hero = [ [ [ [ 0, 0 ], [ 0, 0 ], [ 100, 0 ], [ 100, 0 ] ], [ [ 100, 0 ], [ 100, 0 ], [ 100, 40 ], [ 100, 40 ] ] ].map( c => [ c[ 0 ], c[ 0 ], c[ 2 ], c[ 2 ] ] ) ];
const posterOf = ( views, orientation ) => composePoster( { sheet: [ 297, 420 ], orientation, pen: 0.3, name: 'Porsche 911', index: 'PS-011', category: 'Cars 01/05', specs: [ 'Engine 3.0 l' ] }, { display: font, mono: font }, views );
const single = posterOf( [ { curves: hero } ], 'auto' );
assert.deepEqual( single.sheet, [ 420, 297 ], 'a wide single view turns the card to landscape' );
assert.deepEqual( posterOf( [ { curves: hero } ], 'portrait' ).sheet, [ 297, 420 ], 'unless the orientation is fixed' );
const fourViews = [ { curves: hero, label: 'Side' }, { curves: hero, label: 'Top' }, { curves: hero }, { curves: hero } ];
const stacked = posterOf( fourViews, 'portrait' );
assert.deepEqual( stacked.sheet, [ 297, 420 ] );
// a stack reads as four rows of one or as one column of four: the same arrangement
assert( [ 'rows:1,1,1,1', 'columns:4' ].includes( `${ stacked.arrangement.by }:${ stacked.arrangement.groups }` ), 'four wide views stack on a portrait card' );
// auto never draws smaller than either fixed orientation; here two by two on landscape wins
const best = posterOf( fourViews, 'auto' );
assert( best.layout.artScale >= stacked.layout.artScale && best.layout.artScale >= posterOf( fourViews, 'landscape' ).layout.artScale - 1e-9 );
assert.deepEqual( best.sheet, [ 420, 297 ] ); assert.deepEqual( best.arrangement.groups, [ 2, 2 ] );
assert( ! stacked.svg.includes( 'NaN' ) && stacked.layout.artScale > 0 );
// --- the svg: each view is its own named layer, the lettering is another ---
{

	const { svg, layers } = posterOf( [ { curves: [ square ], name: 'Front left' }, { curves: [ square ], label: 'Side & top' }, { curves: [ square ] } ] );
	assert.deepEqual( layers, [ '1 Corners', PAUSE, '2 Front left', '3 Side & top', '4 View', '5 Lettering' ], 'corner check, a pause, then numbered in plotting order' );
	assert.equal( PAUSE[ 0 ], '!', 'AxiDraw pauses on a name whose very first character is !' );
	assert( /<g id="pause"[^>]*>\s*<\/g>/.test( svg ), 'the pause layer is empty' );
	const found = [ ...svg.matchAll( /<g id="([^"]+)" inkscape:groupmode="layer" inkscape:label="([^"]+)">/g ) ].map( m => [ m[ 1 ], m[ 2 ] ] );
	assert.deepEqual( found, [ [ 'corners', '1 Corners' ], [ 'pause', PAUSE ], [ 'view-1', '2 Front left' ], [ 'view-2', '3 Side &#38; top' ], [ 'view-3', '4 View' ], [ 'lettering', '5 Lettering' ] ], 'layer names are escaped and in reading order' );
	assert.ok( svg.includes( 'xmlns:inkscape=' ) );
	assert.equal( svg.replace( /<g [^>]*>[\s\S]*?<\/g>\n/g, '' ).includes( '<path' ), false, 'nothing is drawn outside a layer' );

}

// --- lettering never relies on the start of a stroke (a pen lands late) ---
assert.deepEqual( lead( [ 0, 0, 10, 0 ] ), [ LEAD, 0, 0, 0, 10, 0 ], 'an open stroke starts a little way in and comes back' );
assert.deepEqual( lead( [ 0, 0, 1, 0 ] ), [ 1, 0, 0, 0, 1, 0 ], 'a short stroke is drawn there and back' );
assert.deepEqual( lead( [ 0, 0, 10, 0, 10, 10, 0, 0 ] ), [ 0, 0, 10, 0, 10, 10, 0, 0, LEAD, 0 ], 'a loop runs on past its own start' );
assert.deepEqual( lead( [ 5, 5, 5, 5 ] ), [ 5, 5, 5, 5 ], 'a dot is left alone' );

// --- wrapped facts come out even, not three and a stray one ---
assert.deepEqual( wrapSpecs( [ 'aaaaaaaa', 'bbbbbbbbbbbb', 'cccccccc', 'dddddd' ], 1, 22, mono ), [ 'aaaaaaaa · bbbbbbbbbbbb', 'cccccccc · dddddd' ], 'three fit on the first line, but two and two is even' );
assert.deepEqual( wrapSpecs( [ 'aa', 'bb' ], 1, 30, mono ), [ 'aa · bb' ], 'one line stays one line' );

// --- pen test card: one pair of twin lines per width, exactly that far apart, all on the card ---
{

	const card = penTestCard( { display: font, mono: font } );
	const twins = card.polys.filter( p => p.length === 6 && p[ 1 ] === p[ 5 ] && Math.abs( p[ 4 ] - p[ 2 ] - PEN_TEST.gauge ) < 1e-9 ).map( p => p[ 1 ] );
	assert.equal( twins.length, PEN_TEST.widths.length * 2 );
	PEN_TEST.widths.forEach( ( w, i ) => assert( Math.abs( twins[ i * 2 + 1 ] - twins[ i * 2 ] - w ) < 1e-9, `row ${ w }: lines ${ w } mm apart` ) );
	for ( const p of card.polys ) for ( let i = 0; i < p.length; i += 2 ) assert( p[ i ] > 0 && p[ i ] < card.sheet[ 0 ] && p[ i + 1 ] > 0 && p[ i + 1 ] < card.sheet[ 1 ], 'nothing runs off the card' );

}

console.log( 'poster: name fitting, pen-scaled text, edge anchoring, tick clearance and multi-view packing passed' );
