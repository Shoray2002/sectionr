// node --test poster.test.js
import assert from 'node:assert/strict';
import { fitName, wrapSpecs, layoutPoster, composePoster, MARGIN, TICK, ARM, NAME_SIZE } from './poster.js';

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
assert.equal( fine.sp, 3.2 ); assert( Math.abs( bold.sp - 5.68 ) < 1e-9 );
const big = layoutPoster( { W: 330, H: 483, pen: 0.3, name: 'Hubble', specs: [ 'A 1' ] }, measure );
assert.equal( big.H - big.rule, fine.H - fine.rule, 'label strip is anchored to the bottom edge' );
assert.equal( big.ixBase, fine.ixBase, 'index is anchored to the top edge' );
assert( big.artBot - big.artTop > fine.artBot - fine.artTop, 'only the drawing box grows' );

// compose with a stub font: a bar glyph, 0.6 em advance
const glyph = { advanceWidth: 600, getPath: ( x, y, fs ) => { const k = fs / 1000; return { commands: [ { type: 'M', x: x + 100 * k, y: y - 700 * k }, { type: 'L', x: x + 300 * k, y: y - 700 * k }, { type: 'L', x: x + 300 * k, y }, { type: 'L', x: x + 100 * k, y }, { type: 'Z' } ] }; } };
const font = { unitsPerEm: 1000, getKerningValue: () => 0, charToGlyph: () => glyph };
const square = [ [ [ 0, 0 ], [ 0, 0 ], [ 50, 0 ], [ 50, 0 ] ], [ [ 50, 0 ], [ 50, 0 ], [ 50, 100 ], [ 50, 100 ] ] ].map( ( c ) => [ c[ 0 ], c[ 0 ], c[ 2 ], c[ 2 ] ] );
for ( const [ W, H ] of [ [ 297, 420 ], [ 279, 432 ], [ 330, 483 ] ] ) for ( const pen of [ 0.3, 0.8 ] ) {

	const { svg, polys, stats, layout } = composePoster( { sheet: [ W, H ], pen, name: 'James Webb Space Telescope', shortName: 'James Webb', index: 'PS-004', category: 'SPACE 04/05', specs: [ 'Mirror 6.5 m', 'Mass 6,161 kg' ] }, { display: font, mono: font }, [ square ] );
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
console.log( 'poster: name fitting, pen-scaled text, edge anchoring and tick clearance passed' );
