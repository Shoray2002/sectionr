// node --test design.test.js
import assert from 'node:assert/strict';
import { defaultDesign, mergeDesign, VIEWS, eulerToQuaternion, projectionQuaternion, qmul } from './design.js';

const d = mergeDesign( defaultDesign(), { modelPath: '/m.glb', params: { strokeWidth: 0.5 }, poster: { name: 'Hubble', specs: [ 'A 1' ] }, quaternion: [ 0, 0, 0, 2 ] } );
assert.equal( d.params.strokeWidth, 0.5 ); assert.equal( d.params.projectionStyle, 'plotter', 'untouched keys keep their defaults' );
assert.deepEqual( d.quaternion, [ 0, 0, 0, 1 ], 'quaternion is normalised' );
assert.deepEqual( defaultDesign().poster.specs, [], 'merging never mutates the defaults' );
assert.throws( () => mergeDesign( defaultDesign(), { params: { strokeWdith: 0.5 } } ), /unknown design field: params.strokeWdith/ );
assert.doesNotThrow( () => mergeDesign( defaultDesign(), { params: { someOldDial: 1 }, legacy: true }, false ), 'old files load leniently' );
assert.throws( () => mergeDesign( defaultDesign(), { poster: { sheet: [ 297 ] } } ), /poster.sheet/ );
assert.throws( () => mergeDesign( defaultDesign(), { params: { strokeWidth: 5 } } ), /pen/ );
assert.throws( () => mergeDesign( defaultDesign(), { quaternion: [ 0, 0, 0, 0 ] } ), /quaternion/ );

const close = ( a, b ) => a.every( ( n, i ) => Math.abs( n - b[ i ] ) < 1e-9 ) || a.every( ( n, i ) => Math.abs( n + b[ i ] ) < 1e-9 );
assert( close( eulerToQuaternion( 0, 180, 0 ), VIEWS.back ) && close( eulerToQuaternion( 90, 0, 0 ), VIEWS.top ) );
assert( close( qmul( VIEWS.left, VIEWS.right ), [ 0, 0, 0, 1 ] ), 'left and right are inverse turns' );
// front view: the sidecar looks down, so the model is tipped a quarter turn about X
assert( close( projectionQuaternion( VIEWS.front ), [ - Math.SQRT1_2, 0, 0, Math.SQRT1_2 ] ) );
console.log( 'design: merge, validation and view maths passed' );
