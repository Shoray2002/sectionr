// Single-line ("centerline") text for pen plotting, from ANY outline font:
// rasterise the glyph outlines, thin the ink to a 1px skeleton (Zhang-Suen),
// trace the skeleton into polylines, map back to mm. The result is stroked at
// pen width — one pass per stem — instead of a filled (double-edged) outline.
// Approximate by nature: junctions can wobble a fraction of a pen width.
// Everything here is pure (no canvas), so it runs in the app, in workers and in
// the sidecar alike.
import { simplifyPoly } from './linework.js';

const f = ( n ) => + n.toFixed( 3 );

// opentype's toPathData() optimiser emits NaN x-coordinates mid-glyph on some
// fonts (Orbitron), which silently truncates the string: serialise ourselves.
export const pathData = ( path ) => path.commands.map( c =>
	c.type === 'Z' ? 'Z'
		: c.type === 'Q' ? `Q${ f( c.x1 ) } ${ f( c.y1 ) } ${ f( c.x ) } ${ f( c.y ) }`
			: c.type === 'C' ? `C${ f( c.x1 ) } ${ f( c.y1 ) } ${ f( c.x2 ) } ${ f( c.y2 ) } ${ f( c.x ) } ${ f( c.y ) }`
				: `${ c.type }${ f( c.x ) } ${ f( c.y ) }` ).join( '' );

// glyph-by-glyph with kerning, bypassing opentype's GSUB feature pipeline
// (font.getPath crashes on some fonts' ccmp tables, e.g. Space Mono).
// Returns the raw path commands for a line of text, in the units of fs.
// snap places each glyph on a whole unit, so when the units are pixels every copy
// of a character rasterises, and therefore thins, identically.
export function outlineCommands( font, text, fs, x, y, snap = false ) {

	const scale = fs / font.unitsPerEm, out = [];
	let prev = null;
	for ( const ch of text ) {

		const g = font.charToGlyph( ch );
		if ( prev ) x += font.getKerningValue( prev, g ) * scale;
		out.push( ...g.getPath( snap ? Math.round( x ) : x, y, fs ).commands );
		x += g.advanceWidth * scale;
		prev = g;

	}

	return out;

}

export function outline( font, text, fs, x, y ) {

	return pathData( { commands: outlineCommands( font, text, fs, x, y ) } );

}

// Path commands -> closed contours as flat [x, y, x, y, ...] arrays. Curves are
// split so no chord strays more than tol from the true curve.
export function flattenCommands( commands, tol ) {

	const out = [];
	let cur = null, x = 0, y = 0;
	const dist = ( px, py, ax, ay, bx, by ) => {

		const dx = bx - ax, dy = by - ay, len = Math.hypot( dx, dy );
		return len ? Math.abs( dx * ( py - ay ) - dy * ( px - ax ) ) / len : Math.hypot( px - ax, py - ay );

	};
	const close = () => { if ( cur && cur.length > 2 ) { if ( cur[ 0 ] !== cur.at( - 2 ) || cur[ 1 ] !== cur.at( - 1 ) ) cur.push( cur[ 0 ], cur[ 1 ] ); out.push( cur ); } cur = null; };
	for ( const c of commands ) {

		if ( c.type === 'M' ) { close(); cur = [ c.x, c.y ]; } else if ( c.type === 'Z' ) { close(); continue; } else if ( ! cur ) continue;
		else if ( c.type === 'L' ) cur.push( c.x, c.y );
		else {

			const cubic = c.type === 'C';
			const d = Math.max( dist( c.x1, c.y1, x, y, c.x, c.y ), cubic ? dist( c.x2, c.y2, x, y, c.x, c.y ) : 0 );
			const n = Math.min( 64, Math.max( 1, Math.ceil( Math.sqrt( d / tol ) ) ) );
			for ( let i = 1; i <= n; i ++ ) {

				const t = i / n, u = 1 - t;
				if ( cubic ) cur.push( u * u * u * x + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x, u * u * u * y + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y );
				else cur.push( u * u * x + 2 * u * t * c.x1 + t * t * c.x, u * u * y + 2 * u * t * c.y1 + t * t * c.y );

			}

		}
		x = c.x; y = c.y;

	}
	close();
	return out;

}

// Nonzero-winding fill of closed contours into a 0/1 bitmap, sampled at pixel
// centres. Replaces the browser canvas the skeleton used to need.
export function fillContours( contours, w, h ) {

	const rows = Array.from( { length: h }, () => [] );
	for ( const p of contours ) for ( let i = 0; i < p.length - 2; i += 2 ) {

		const x0 = p[ i ], y0 = p[ i + 1 ], x1 = p[ i + 2 ], y1 = p[ i + 3 ];
		if ( y0 === y1 ) continue;
		const dir = y1 > y0 ? 1 : - 1, top = Math.min( y0, y1 ), bot = Math.max( y0, y1 );
		for ( let r = Math.max( 0, Math.ceil( top - 0.5 ) ); r < h && r + 0.5 < bot; r ++ ) rows[ r ].push( [ x0 + ( r + 0.5 - y0 ) / ( y1 - y0 ) * ( x1 - x0 ), dir ] );

	}
	const img = new Uint8Array( w * h );
	rows.forEach( ( hits, r ) => {

		hits.sort( ( a, b ) => a[ 0 ] - b[ 0 ] );
		let wind = 0;
		for ( let i = 0; i < hits.length - 1; i ++ ) {

			wind += hits[ i ][ 1 ];
			if ( ! wind ) continue;
			for ( let c = Math.max( 0, Math.ceil( hits[ i ][ 0 ] - 0.5 ) ); c < w && c + 0.5 < hits[ i + 1 ][ 0 ]; c ++ ) img[ r * w + c ] = 1;

		}

	} );
	return img;

}

export function advance( font, text, fs ) {

	const scale = fs / font.unitsPerEm;
	let w = 0, prev = null;
	for ( const ch of text ) {

		const g = font.charToGlyph( ch );
		if ( prev ) w += font.getKerningValue( prev, g ) * scale;
		w += g.advanceWidth * scale;
		prev = g;

	}

	return w;

}

// Zhang-Suen thinning + skeleton tracing. img: Uint8Array(w*h) of 0/1 ink
// (mutated in place). Returns pixel polylines [[x,y],...] covering every
// skeleton edge exactly once; isolated pixels come back as 2-point dots.
export function skeletonize( img, w, h ) {

	const idx = ( x, y ) => y * w + x;
	const del = [];
	let changed = true;
	while ( changed ) {

		changed = false;
		for ( const step of [ 0, 1 ] ) {

			del.length = 0;
			for ( let y = 1; y < h - 1; y ++ ) for ( let x = 1; x < w - 1; x ++ ) {

				if ( ! img[ idx( x, y ) ] ) continue;
				const p2 = img[ idx( x, y - 1 ) ], p3 = img[ idx( x + 1, y - 1 ) ], p4 = img[ idx( x + 1, y ) ], p5 = img[ idx( x + 1, y + 1 ) ],
					p6 = img[ idx( x, y + 1 ) ], p7 = img[ idx( x - 1, y + 1 ) ], p8 = img[ idx( x - 1, y ) ], p9 = img[ idx( x - 1, y - 1 ) ];
				const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
				if ( B < 2 || B > 6 ) continue;
				const seq = [ p2, p3, p4, p5, p6, p7, p8, p9, p2 ];
				let A = 0;
				for ( let i = 0; i < 8; i ++ ) if ( seq[ i ] === 0 && seq[ i + 1 ] === 1 ) A ++;
				if ( A !== 1 ) continue;
				if ( step === 0 ? p2 * p4 * p6 || p4 * p6 * p8 : p2 * p4 * p8 || p2 * p6 * p8 ) continue;
				del.push( idx( x, y ) );

			}

			if ( del.length ) { changed = true; for ( const i of del ) img[ i ] = 0; }

		}

	}

	// trace: walk unused edges between 8-adjacent pixels, breaking at junctions.
	// Diagonal hops are dropped when an orthogonal ink pixel already links the
	// two — staircase triangles otherwise read as junctions and shred chains
	// into hundreds of 1-edge strokes (a pen lift each).
	const N8 = [ [ 1, 0 ], [ - 1, 0 ], [ 0, 1 ], [ 0, - 1 ], [ 1, 1 ], [ 1, - 1 ], [ - 1, 1 ], [ - 1, - 1 ] ];
	const nbrs = ( x, y ) => {

		const out = [];
		for ( const [ dx, dy ] of N8 ) {

			const a = x + dx, b = y + dy;
			if ( a < 0 || b < 0 || a >= w || b >= h || ! img[ idx( a, b ) ] ) continue;
			if ( dx && dy && ( img[ idx( a, y ) ] || img[ idx( x, b ) ] ) ) continue;
			out.push( [ a, b ] );

		}

		return out;

	};
	const ekey = ( a, b, c, d ) => a < c || a === c && b < d ? `${ a },${ b },${ c },${ d }` : `${ c },${ d },${ a },${ b }`;
	const used = new Set();
	const pixels = [];
	for ( let y = 0; y < h; y ++ ) for ( let x = 0; x < w; x ++ ) if ( img[ idx( x, y ) ] ) pixels.push( [ x, y ] );
	const polys = [];
	// endpoints & junctions first so chains start/stop there; leftover loops after
	const starts = [ ...pixels.filter( ( [ x, y ] ) => nbrs( x, y ).length !== 2 ), ...pixels ];
	for ( const [ sx, sy ] of starts ) {

		for ( ;; ) {

			let cur = [ sx, sy ];
			let nxt = nbrs( sx, sy ).find( ( [ a, b ] ) => ! used.has( ekey( sx, sy, a, b ) ) );
			if ( ! nxt ) break;
			const poly = [ cur ];
			used.add( ekey( sx, sy, nxt[ 0 ], nxt[ 1 ] ) );
			while ( nxt ) {

				poly.push( nxt );
				cur = nxt;
				const open = nbrs( cur[ 0 ], cur[ 1 ] ).filter( ( [ a, b ] ) => ! used.has( ekey( cur[ 0 ], cur[ 1 ], a, b ) ) );
				nxt = open.length === 1 ? open[ 0 ] : null; // stop at junctions & ends
				if ( nxt ) used.add( ekey( cur[ 0 ], cur[ 1 ], nxt[ 0 ], nxt[ 1 ] ) );

			}

			polys.push( poly );

		}

	}

	for ( const [ x, y ] of pixels ) if ( ! nbrs( x, y ).length ) polys.push( [ [ x, y ], [ x, y ] ] ); // i-dots, periods
	return polys;

}

const PX_EM = 96; // raster resolution per em — stems stay ≥3px down to ~2mm text
const cache = new Map(); // previews rebuild per keystroke; skeletons don't change

// Connected patches of ink (8-neighbour), each with its pixels and centre.
// One continuous stroke per connected shape, shapes in order from left to right.
// The tracer hands back a letter as separate chains in raster order, so a pen would
// dab at every letter along the line and come back later for the rest, leaving a dot
// at each touch. Here the chains become a small graph (nodes where chains meet) and
// each connected shape is walked in one go: an undrawn branch if there is one,
// straightest first, otherwise back over drawn ink to the nearest unfinished node.
// A letter costs one pen-down, plus one for a separate dot.
// ponytail: greedy walk, not the shortest possible retrace; letters are a few edges.
export function oneStroke( chains ) {

	const key = p => p[ 0 ] + ',' + p[ 1 ];
	const dir = ( p, q ) => { const d = Math.hypot( q[ 0 ] - p[ 0 ], q[ 1 ] - p[ 1 ] ) || 1; return [ ( q[ 0 ] - p[ 0 ] ) / d, ( q[ 1 ] - p[ 1 ] ) / d ]; };
	const ends = new Set( chains.flatMap( c => [ key( c[ 0 ] ), key( c.at( - 1 ) ) ] ) );
	const at = new Map(); // node -> the edges that touch it
	const edges = [];
	for ( const c of chains ) {

		// cut a chain wherever another chain ends on it
		for ( let from = 0, i = 1; i < c.length; i ++ ) {

			if ( i < c.length - 1 && ! ends.has( key( c[ i ] ) ) ) continue;
			// The pixel chain is a staircase. A pen should get the line it stands for, so each
			// piece is averaged over five pixels (ends stay put) and then thinned to within
			// 0.3 px. The directions it leaves each end in are taken from the pixels first.
			const raw = c.slice( from, i + 1 ), n = raw.length - 1, pts = [];
			const flat = simplifyPoly( raw.flatMap( ( p, j ) => {

				if ( j === 0 || j === n ) return p;
				const near = raw.slice( Math.max( 0, j - 2 ), j + 3 );
				return [ near.reduce( ( t, q ) => t + q[ 0 ], 0 ) / near.length, near.reduce( ( t, q ) => t + q[ 1 ], 0 ) / near.length ];

			} ), 0.3 ** 2 );
			for ( let k = 0; k < flat.length; k += 2 ) pts.push( [ flat[ k ], flat[ k + 1 ] ] );
			const e = { pts, a: key( raw[ 0 ] ), b: key( raw[ n ] ), da: dir( raw[ 0 ], raw[ Math.min( 6, n ) ] ), db: dir( raw[ n ], raw[ Math.max( 0, n - 6 ) ] ), used: false };
			edges.push( e );
			for ( const n of new Set( [ e.a, e.b ] ) ) { if ( ! at.has( n ) ) at.set( n, [] ); at.get( n ).push( e ); }
			from = i;

		}

	}
	const far = ( e, n ) => e.a === n ? e.b : e.a;
	const from = ( e, n ) => e.a === n ? e.pts : e.pts.slice().reverse(); // the edge's points, leaving node n
	const seen = new Set(), out = [];
	for ( const first of at.keys() ) {

		if ( seen.has( first ) ) continue;
		const nodes = [ first ];
		seen.add( first );
		for ( const n of nodes ) for ( const e of at.get( n ) ) { const m = far( e, n ); if ( ! seen.has( m ) ) { seen.add( m ); nodes.push( m ); } }
		// start where a hand would: at a loose end if there is one, the highest, then the leftmost
		const xy = n => n.split( ',' ).map( Number ), odd = nodes.filter( n => at.get( n ).reduce( ( t, e ) => t + ( e.a === e.b ? 2 : 1 ), 0 ) % 2 );
		let u = ( odd.length ? odd : nodes ).reduce( ( a, b ) => { const p = xy( a ), q = xy( b ); return q[ 1 ] < p[ 1 ] || q[ 1 ] === p[ 1 ] && q[ 0 ] < p[ 0 ] ? b : a; } );
		const walk = [ xy( u ) ];
		let heading = [ 0, 1 ];
		const draw = ( e, n ) => { walk.push( ...from( e, n ).slice( 1 ) ); e.used = true; const d = e.a === n ? e.db : e.da; heading = [ - d[ 0 ], - d[ 1 ] ]; return far( e, n ); };
		for ( let left = new Set( nodes.flatMap( n => at.get( n ) ) ).size; left; ) {

			const open = at.get( u ).filter( e => ! e.used );
			if ( open.length ) {

				const h = heading, straight = e => { const d = e.a === u ? e.da : e.db; return d[ 0 ] * h[ 0 ] + d[ 1 ] * h[ 1 ]; };
				u = draw( open.reduce( ( a, b ) => straight( b ) > straight( a ) ? b : a ), u );
				left --;
				continue;

			}
			// nothing new here: go back over drawn ink to the nearest node with a branch left
			const via = new Map( [ [ u, null ] ] ), queue = [ u ];
			let goal = null;
			for ( const n of queue ) {

				if ( at.get( n ).some( e => ! e.used ) ) { goal = n; break; }
				for ( const e of at.get( n ) ) { const m = far( e, n ); if ( ! via.has( m ) ) { via.set( m, [ e, n ] ); queue.push( m ); } }

			}
			const path = [];
			for ( let n = goal; via.get( n ); n = via.get( n )[ 1 ] ) path.unshift( via.get( n ) );
			for ( const [ e, n ] of path ) u = draw( e, n );

		}
		out.push( walk );

	}
	const mid = w => { let lo = Infinity, hi = - Infinity; for ( const p of w ) { lo = Math.min( lo, p[ 0 ] ); hi = Math.max( hi, p[ 0 ] ); } return lo + hi; };
	return out.map( w => [ mid( w ), w ] ).sort( ( a, b ) => a[ 0 ] - b[ 0 ] ).map( a => a[ 1 ] );

}

// True when a blob has other ink on all four sides: the dot inside a zero. Drawn with a
// pen it only fills the counter in, so it is left out. Full stops, middle dots and
// i-dots are open on at least one side and stay.
export function ringed( img, w, h, blob ) {

	const own = new Set( blob.pixels ), x0 = Math.round( blob.x ), y0 = Math.round( blob.y );
	return blob.pixels.length < 0.03 * PX_EM * PX_EM && [ [ 1, 0, 0.3 ], [ - 1, 0, 0.3 ], [ 0, 1, 0.45 ], [ 0, - 1, 0.45 ] ].every( ( [ dx, dy, reach ] ) => {

		for ( let k = 1; k <= reach * PX_EM; k ++ ) {

			const x = x0 + dx * k, y = y0 + dy * k, i = y * w + x;
			if ( x < 0 || y < 0 || x >= w || y >= h ) return false;
			if ( img[ i ] && ! own.has( i ) ) return true;

		}
		return false;

	} );

}

function inkBlobs( img, w, h ) {

	const seen = new Uint8Array( w * h ), out = [];
	for ( let start = 0; start < img.length; start ++ ) {

		if ( ! img[ start ] || seen[ start ] ) continue;
		const pixels = [], stack = [ start ];
		let sx = 0, sy = 0;
		seen[ start ] = 1;
		while ( stack.length ) {

			const i = stack.pop(), x = i % w, y = ( i - x ) / w;
			pixels.push( i ); sx += x; sy += y;
			for ( let dy = - 1; dy <= 1; dy ++ ) for ( let dx = - 1; dx <= 1; dx ++ ) {

				const nx = x + dx, ny = y + dy, n = ny * w + nx;
				if ( nx < 0 || ny < 0 || nx >= w || ny >= h || ! img[ n ] || seen[ n ] ) continue;
				seen[ n ] = 1; stack.push( n );

			}

		}
		out.push( { pixels, x: sx / pixels.length, y: sy / pixels.length } );

	}
	return out;

}

// Single-line strokes for text, as polylines [[x, y], ...] in mm relative to the
// text origin (baseline start). Cached, since previews rebuild per keystroke.
export function centerlineRuns( font, fontKey, text, fs ) {

	const key = `${ fontKey }|${ fs }|${ text }`;
	const hit = cache.get( key );
	if ( hit !== undefined ) return hit;
	const PAD = 4, base = Math.ceil( PX_EM * 1.1 );
	const s = PX_EM / fs; // px per mm
	const w = Math.ceil( advance( font, text, PX_EM ) ) + 2 * PAD;
	const h = Math.ceil( PX_EM * 1.5 ) + 2 * PAD;
	const img = fillContours( flattenCommands( outlineCommands( font, text, PX_EM, PAD, base, true ), 0.2 ), w, h );
	const blobs = inkBlobs( img, w, h ), filled = img.slice();
	// the dot inside a zero goes (see ringed), whether thinning kept it as a pixel or erased it
	const inner = new Set( blobs.filter( b => ringed( filled, w, h, b ) ).flatMap( b => b.pixels ) );
	const polys = skeletonize( img, w, h ).filter( p => ! inner.has( p[ 0 ][ 1 ] * w + p[ 0 ][ 0 ] ) );
	// Thinning can erase a small round blob completely (a full stop, a middle dot).
	// Any blob left with no skeleton gets a dot back at its centre.
	for ( const blob of blobs ) if ( ! inner.has( blob.pixels[ 0 ] ) && ! blob.pixels.some( i => img[ i ] ) ) polys.push( [ [ blob.x, blob.y ], [ blob.x, blob.y ] ] );
	const runs = oneStroke( polys ).map( poly => poly.map( ( [ px, py ] ) => [ ( px - PAD ) / s, ( py - base ) / s ] ) );
	if ( cache.size > 300 ) cache.clear(); // ponytail: crude cap beats an LRU here
	cache.set( key, runs );
	return runs;

}

// centerline path data for text with its baseline at (x, y) in mm
export function centerlineText( font, fontKey, text, fs, x, y ) {

	return shift( centerlineRuns( font, fontKey, text, fs ), x, y );

}

const shift = ( runs, x, y ) => runs
	.map( run => 'M' + run.map( p => `${ f( p[ 0 ] + x ) } ${ f( p[ 1 ] + y ) }` ).join( 'L' ) )
	.join( '' );
