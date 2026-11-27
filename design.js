// The design document: everything needed to reproduce one poster. The app, the
// sidecar and the MCP tools all read and write this one shape, so a design made
// by hand and one made over MCP are the same file.
export const DEFAULT_PARAMS = {
	displayDrawThroughProjection: false,
	includeIntersectionEdges: false,
	smoothCurves: true, // fit visible strokes without changing surface visibility
	projectionStyle: 'plotter',
	angleThreshold: 50,
	visibilityCullMeshes: false,
	decimate: false,
	simplifyBudget: 200000,
	visibleColor: '#ffffff',
	hiddenColor: '#999999',
	strokeWidth: 0.3, // pen width in mm
	previewBg: '#141414',
	minLineFrac: 0.1,   // drop strokes shorter than this % of the print's longest side
	simplifyFrac: 0.06, // curve tolerance as % of longest side (0.18mm at 300mm)
	smooth: 0,          // Taubin smoothing passes in the sidecar (re-project to apply)
	hiddenGroups: [],   // model parts (OBJ groups / glTF nodes) left out of the projection
	autoGenerate: true, // re-project after orientation or projection changes (off for very heavy models)
};
export const DEFAULT_POSTER = {
	sheet: [ 297, 420 ], // mm, the actual cut of card
	orientation: 'auto', // 'portrait' | 'landscape' | 'auto' = whichever way round gives the larger drawing
	name: '',            // full name, shown large and hollow
	shortName: '',       // headline fallback when the full name cannot fit
	index: '',           // top-left, e.g. PS—004
	category: '',        // top-right, e.g. SPACE 04/05
	specs: [],           // three or four facts, e.g. "Mirror 6.5 m"
	signature: '',       // blank = "PEN ON PAPER · n STROKES · n M OF INK"
};
export const SHEETS = { 'A3': [ 297, 420 ], '11x17in': [ 279, 432 ], '12x18in': [ 305, 457 ], 'SRA3': [ 320, 450 ], '13x19in': [ 330, 483 ] };
// views: the orientations drawn on the sheet, in reading order, all at one scale.
// Empty means a single view: the working orientation in quaternion.
export const MAX_VIEWS = 6;
export const defaultDesign = () => ( { modelPath: null, quaternion: [ 0, 0, 0, 1 ], views: [], params: structuredClone( DEFAULT_PARAMS ), poster: structuredClone( DEFAULT_POSTER ) } );

const axis = ( x, y, z, deg ) => { const h = deg * Math.PI / 360, s = Math.sin( h ); return [ x * s, y * s, z * s, Math.cos( h ) ]; };
export const qmul = ( a, b ) => [
	a[ 3 ] * b[ 0 ] + a[ 0 ] * b[ 3 ] + a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ],
	a[ 3 ] * b[ 1 ] - a[ 0 ] * b[ 2 ] + a[ 1 ] * b[ 3 ] + a[ 2 ] * b[ 0 ],
	a[ 3 ] * b[ 2 ] + a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] + a[ 2 ] * b[ 3 ],
	a[ 3 ] * b[ 3 ] - a[ 0 ] * b[ 0 ] - a[ 1 ] * b[ 1 ] - a[ 2 ] * b[ 2 ],
];
// Model orientations as seen on screen; the six flat ones match the app's snap buttons.
const ISO = 35.264;
export const VIEWS = {
	front: [ 0, 0, 0, 1 ], back: axis( 0, 1, 0, 180 ), right: axis( 0, 1, 0, - 90 ), left: axis( 0, 1, 0, 90 ), top: axis( 1, 0, 0, 90 ), bottom: axis( 1, 0, 0, - 90 ),
	'iso-front-right': qmul( axis( 1, 0, 0, ISO ), axis( 0, 1, 0, - 45 ) ), 'iso-front-left': qmul( axis( 1, 0, 0, ISO ), axis( 0, 1, 0, 45 ) ),
	'iso-back-right': qmul( axis( 1, 0, 0, ISO ), axis( 0, 1, 0, - 135 ) ), 'iso-back-left': qmul( axis( 1, 0, 0, ISO ), axis( 0, 1, 0, 135 ) ),
};
// The preset a quaternion matches, in words ("Front", "Front left"); '' for a free orientation.
export const viewName = q => {

	const hit = Object.keys( VIEWS ).find( k => Math.abs( VIEWS[ k ].reduce( ( s, n, i ) => s + n * q[ i ], 0 ) ) > 0.9999 );
	return hit ? hit.replace( 'iso-', '' ).replace( '-', ' ' ).replace( /^./, c => c.toUpperCase() ) : '';

};
// degrees about the screen's X (tilt), Y (turn) and Z (roll), applied Z first
export const eulerToQuaternion = ( x, y, z ) => qmul( axis( 1, 0, 0, x ), qmul( axis( 0, 1, 0, y ), axis( 0, 0, 1, z ) ) );
// the sidecar projects straight down; this turns the on-screen orientation into that frame
export const projectionQuaternion = q => qmul( axis( 1, 0, 0, - 90 ), q );

const isNum = n => typeof n === 'number' && Number.isFinite( n );
// Merge a partial design into a full one. Arrays and scalars replace; params and
// poster merge key by key. strict rejects unknown keys so a typo is an error, not
// a silent no-op; loading old files passes strict = false.
export function mergeDesign( base, patch, strict = true ) {

	const out = structuredClone( base );
	const unknown = k => { if ( strict ) throw new Error( `unknown design field: ${ k }` ); };
	for ( const [ k, v ] of Object.entries( patch || {} ) ) {

		if ( k === 'modelPath' ) out.modelPath = v;
		else if ( k === 'quaternion' ) out.quaternion = v;
		else if ( k === 'views' ) out.views = v;
		else if ( k === 'params' || k === 'poster' ) {

			const defaults = k === 'params' ? DEFAULT_PARAMS : DEFAULT_POSTER;
			for ( const [ kk, vv ] of Object.entries( v || {} ) ) { if ( kk in defaults ) out[ k ][ kk ] = vv; else unknown( `${ k }.${ kk }` ); }

		} else unknown( k );

	}
	const q = out.quaternion, len = Array.isArray( q ) && q.length === 4 && q.every( isNum ) ? Math.hypot( ...q ) : 0;
	if ( ! len ) throw new Error( 'quaternion must be four finite numbers [x, y, z, w]' );
	out.quaternion = q.map( n => n / len );
	// a view may be given as a preset name, euler degrees or a quaternion
	if ( ! Array.isArray( out.views ) || out.views.length > MAX_VIEWS ) throw new Error( `views must be a list of at most ${ MAX_VIEWS } views` );
	out.views = out.views.map( ( v, i ) => {

		if ( ! v || typeof v !== 'object' ) throw new Error( `views[${ i }] must be an object` );
		for ( const key of Object.keys( v ) ) if ( ! [ 'quaternion', 'view', 'euler', 'label', 'scale' ].includes( key ) ) unknown( `views[${ i }].${ key }` );
		if ( v.view !== undefined && ! VIEWS[ v.view ] ) throw new Error( `views[${ i }].view "${ v.view }" is not a preset. Use one of: ${ Object.keys( VIEWS ).join( ', ' ) }` );
		const vq = v.euler ? eulerToQuaternion( ...v.euler ) : v.view ? VIEWS[ v.view ] : v.quaternion;
		const vlen = Array.isArray( vq ) && vq.length === 4 && vq.every( isNum ) ? Math.hypot( ...vq ) : 0;
		if ( ! vlen ) throw new Error( `views[${ i }] needs a quaternion, a view preset or euler degrees` );
		const scale = v.scale ?? 1;
		if ( ! isNum( scale ) || scale < 0.1 || scale > 1 ) throw new Error( `views[${ i }].scale must be 0.1 to 1 (1 = same scale as the others)` );
		if ( v.label !== undefined && typeof v.label !== 'string' ) throw new Error( `views[${ i }].label must be text` );
		return { quaternion: vq.map( n => n / vlen ), label: v.label ?? '', scale };

	} );
	if ( out.modelPath !== null && typeof out.modelPath !== 'string' ) throw new Error( 'modelPath must be a file path or null' );
	const { sheet, specs } = out.poster, pen = out.params.strokeWidth;
	if ( ! Array.isArray( sheet ) || sheet.length !== 2 || ! sheet.every( n => isNum( n ) && n >= 100 && n <= 1500 ) ) throw new Error( 'poster.sheet must be [width, height] in mm, each 100 to 1500' );
	if ( ! isNum( pen ) || pen < 0.05 || pen > 2 ) throw new Error( 'params.strokeWidth (pen, mm) must be 0.05 to 2' );
	if ( ! Array.isArray( specs ) || ! specs.every( s => typeof s === 'string' ) ) throw new Error( 'poster.specs must be a list of strings' );
	if ( ! Array.isArray( out.params.hiddenGroups ) ) throw new Error( 'params.hiddenGroups must be a list of part names' );
	if ( ! [ 'auto', 'portrait', 'landscape' ].includes( out.poster.orientation ) ) throw new Error( 'poster.orientation must be auto, portrait or landscape' );
	for ( const k of [ 'name', 'shortName', 'index', 'category', 'signature' ] ) if ( typeof out.poster[ k ] !== 'string' ) throw new Error( `poster.${ k } must be text` );
	return out;

}
