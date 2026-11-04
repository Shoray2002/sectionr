// Stroke cleanup off the main thread: stitch, simplify, fit, dedupe, order.
// One worker per stroke set so visible and hidden ink clean in parallel.
import { buildPolylines, simplifyPoly, fitPolyline, flattenCurves, cleanPlotterCurves } from './linework.js';
import { sortPlotterCurves } from './plotter.js';

self.onmessage = ( { data: { raw, eps, minLen, tolerance, smoothCurves, epsilon, gap, flatTol } } ) => {

	const stage = s => postMessage( { stage: s } );
	stage( 'stitching' );
	const polys = buildPolylines( raw, eps, minLen );
	stage( 'fitting' );
	const fitted = polys.map( p => fitPolyline( simplifyPoly( p, ( tolerance * ( smoothCurves ? 0.25 : 1 ) ) ** 2 ), smoothCurves ? tolerance * 0.75 : 0 ) );
	stage( 'ordering' );
	const curves = sortPlotterCurves( cleanPlotterCurves( fitted, epsilon, gap ) );
	postMessage( { curves, polys: curves.map( c => flattenCurves( c, flatTol ) ) } );

};
