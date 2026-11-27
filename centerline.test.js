// node centerline.test.js — pure skeleton parts (canvas rasterising is browser-only)
import assert from 'node:assert';
import { skeletonize, outline, fillContours, flattenCommands, centerlineRuns, oneStroke, ringed } from './centerline.js';

const bitmap = ( w, h, on ) => {

	const img = new Uint8Array( w * h );
	for ( let y = 0; y < h; y ++ ) for ( let x = 0; x < w; x ++ ) if ( on( x, y ) ) img[ y * w + x ] = 1;
	return img;

};

// 3px-thick horizontal bar thins to a single centerline chain
{
	const w = 24, h = 9;
	const polys = skeletonize( bitmap( w, h, ( x, y ) => x >= 2 && x <= 21 && y >= 3 && y <= 5 ), w, h );
	assert.equal( polys.length, 1 );
	const xs = polys[ 0 ].map( p => p[ 0 ] ), ys = polys[ 0 ].map( p => p[ 1 ] );
	assert( Math.min( ...xs ) <= 4 && Math.max( ...xs ) >= 19 ); // spans the bar
	assert( ys.every( y => y >= 3 && y <= 5 ) );                 // stays on the centerline
}

// plus sign keeps all four arms, each edge drawn exactly once
{
	const w = 21, h = 21;
	const polys = skeletonize( bitmap( w, h, ( x, y ) => ( x >= 9 && x <= 11 && y >= 2 && y <= 18 ) || ( y >= 9 && y <= 11 && x >= 2 && x <= 18 ) ), w, h );
	const pts = polys.flat();
	assert( pts.some( ( [ x ] ) => x <= 4 ) && pts.some( ( [ x ] ) => x >= 16 ) );
	assert( pts.some( ( [ , y ] ) => y <= 4 ) && pts.some( ( [ , y ] ) => y >= 16 ) );
	const seen = new Set();
	for ( const poly of polys ) for ( let i = 1; i < poly.length; i ++ ) {

		const k = [ poly[ i - 1 ], poly[ i ] ].sort().join( ';' );
		assert( ! seen.has( k ), 'edge drawn twice: ' + k );
		seen.add( k );

	}
}

// isolated pixel (i-dot) becomes a 2-point dot the round cap can render
{
	const polys = skeletonize( bitmap( 5, 5, ( x, y ) => x === 2 && y === 2 ), 5, 5 );
	assert.deepEqual( polys, [ [ [ 2, 2 ], [ 2, 2 ] ] ] );
}

// closed loop (an 'O') traces as a cycle, no pixels lost
{
	const w = 15, h = 15;
	const ring = ( x, y ) => { const d = Math.hypot( x - 7, y - 7 ); return d >= 3.5 && d <= 6; };
	const polys = skeletonize( bitmap( w, h, ring ), w, h );
	assert( polys.flat().length >= 8 ); // the ring survives thinning
}

console.log( 'ok' );

// Glyph paths are serialised from the command list, not opentype's toPathData()
// optimiser, which emits NaN coordinates mid-glyph on some fonts (Orbitron).
const stubGlyph = ( adv, commands ) => ( { advanceWidth: adv, getPath: ( x, y ) => ( { commands: commands.map( c => ( { ...c, x: c.x + x, y: c.y + y, x1: c.x1 === undefined ? undefined : c.x1 + x, y1: c.y1 === undefined ? undefined : c.y1 + y } ) ) } ) } );
const stubFont = { unitsPerEm: 1000, getKerningValue: () => 0, charToGlyph: () => stubGlyph( 500, [ { type: 'M', x: 0, y: 0 }, { type: 'Q', x1: 1, y1: 2, x: 3, y: 4 }, { type: 'Z' } ] ) };
assert.equal( outline( stubFont, 'ab', 10, 100, 200 ), 'M100 200Q101 202 103 204ZM105 200Q106 202 108 204Z' );
assert( ! outline( stubFont, 'abc', 10, 0, 0 ).includes( 'NaN' ) );

// Pure rasteriser: a square with a square hole (opposite winding) fills as a ring.
const ring = fillContours( [ [ 1, 1, 9, 1, 9, 9, 1, 9, 1, 1 ], [ 3, 3, 3, 7, 7, 7, 7, 3, 3, 3 ] ], 10, 10 );
assert.equal( ring[ 1 * 10 + 1 ], 1, 'inside the outer square' );
assert.equal( ring[ 5 * 10 + 5 ], 0, 'the hole stays empty' );
assert.equal( ring[ 0 ], 0, 'outside stays empty' );
assert.equal( ring.reduce( ( a, b ) => a + b, 0 ), 64 - 16 );
// curves flatten to closed contours within tolerance
const arc = flattenCommands( [ { type: 'M', x: 0, y: 0 }, { type: 'Q', x1: 10, y1: 0, x: 10, y: 10 }, { type: 'Z' } ], 0.05 );
assert.equal( arc.length, 1 );
assert( arc[ 0 ].length > 10 && arc[ 0 ][ 0 ] === arc[ 0 ].at( - 2 ) && arc[ 0 ][ 1 ] === arc[ 0 ].at( - 1 ), 'contour is closed' );
// a bar-shaped glyph thins to one stroke along its length, with no canvas involved
const bar = { advanceWidth: 600, getPath: ( x, y, fs ) => { const k = fs / 1000; return { commands: [ { type: 'M', x: x + 100 * k, y: y - 700 * k }, { type: 'L', x: x + 200 * k, y: y - 700 * k }, { type: 'L', x: x + 200 * k, y }, { type: 'L', x: x + 100 * k, y }, { type: 'Z' } ] }; } };
const barFont = { unitsPerEm: 1000, getKerningValue: () => 0, charToGlyph: () => bar };
const runs = centerlineRuns( barFont, 'bar', 'I', 10 );
assert.equal( runs.length, 1, 'one stroke for one stem' );
const ys = runs[ 0 ].map( p => p[ 1 ] );
assert( Math.max( ...ys ) - Math.min( ...ys ) > 5, 'the stroke runs the height of the stem' );
assert( runs[ 0 ].every( p => Math.abs( p[ 0 ] - 1.5 ) < 0.2 ), 'and sits on its centre line' );

// A 2x2 blob of ink thins away to nothing, which used to drop round full stops.
const block = new Uint8Array( 36 ); for ( const [ x, y ] of [ [ 2, 2 ], [ 3, 2 ], [ 2, 3 ], [ 3, 3 ] ] ) block[ y * 6 + x ] = 1;
assert.equal( skeletonize( block, 6, 6 ).length, 0, 'the thinning step erases a 2x2 blob' );
// a glyph that rasterises to exactly that blob must still come out as a dot
const dotGlyph = { advanceWidth: 300, getPath: ( x, y ) => ( { commands: [ { type: 'M', x: x + 10, y: y - 12 }, { type: 'L', x: x + 12, y: y - 12 }, { type: 'L', x: x + 12, y: y - 10 }, { type: 'L', x: x + 10, y: y - 10 }, { type: 'Z' } ] } ) };
const dotRuns = centerlineRuns( { unitsPerEm: 1000, getKerningValue: () => 0, charToGlyph: () => dotGlyph }, 'dot', '.', 10 );
assert.equal( dotRuns.length, 1, 'a full stop survives as one dot' );
assert.deepEqual( dotRuns[ 0 ][ 0 ], dotRuns[ 0 ][ 1 ], 'drawn as a pen tap' );

// a letter is written in one stroke, and shapes come out left to right
{
	const stem = Array.from( { length: 11 }, ( _, y ) => [ 0, y ] );                    // top to baseline, passing the branch at y = 3
	const arch = [ [ 0, 3 ], [ 1, 2 ], [ 2, 2 ], [ 3, 2 ], [ 4, 3 ], [ 5, 4 ], [ 6, 5 ], [ 6, 6 ], [ 6, 7 ], [ 6, 8 ], [ 6, 9 ], [ 6, 10 ] ];
	const loop = [ [ 30, 0 ], [ 34, 0 ], [ 34, 4 ], [ 30, 4 ], [ 30, 0 ] ], dot = [ [ 20, 5 ], [ 20, 5 ] ];
	const out = oneStroke( [ loop, arch, dot, stem ] );
	assert.equal( out.length, 3, 'an n is one stroke, not a stem and an arch' );
	const [ n, d, o ] = out;
	assert.deepEqual( [ n[ 0 ], n.at( - 1 ) ], [ [ 0, 0 ], [ 6, 10 ] ], 'starts at the top, ends at the foot of the arch' );
	const foot = n.findIndex( p => p[ 0 ] === 0 && p[ 1 ] === 10 ), branch = n.findLastIndex( p => p[ 0 ] === 0 && p[ 1 ] === 3 );
	assert( foot > 0 && branch > foot, 'down the stem, back up over its own ink to the branch, then over the arch' );
	assert.deepEqual( d, dot );
	assert.deepEqual( o[ 0 ], o.at( - 1 ), 'a loop closes on itself' );
}

// the dot inside a zero is ringed by ink; a full stop or an i-dot is not
{
	const w = 90, h = 120, at = ( x, y ) => y * w + x;
	const pixels = [ at( 44, 59 ), at( 45, 59 ), at( 44, 60 ), at( 45, 60 ) ], blob = { pixels, x: 44.5, y: 59.5 };
	const zero = bitmap( w, h, ( x, y ) => Math.abs( ( ( x - 45 ) / 20 ) ** 2 + ( ( y - 60 ) / 35 ) ** 2 - 1 ) < 0.25 || pixels.includes( at( x, y ) ) );
	const idot = bitmap( w, h, ( x, y ) => x >= 43 && x <= 46 && y >= 75 || pixels.includes( at( x, y ) ) );
	assert.equal( ringed( zero, w, h, blob ), true );
	assert.equal( ringed( idot, w, h, blob ), false );
}
