// node --test design.test.js
import assert from 'node:assert/strict';
import { defaultDesign, mergeDesign, VIEWS, viewName, eulerToQuaternion, projectionQuaternion, qmul } from './design.js';

const d = mergeDesign( defaultDesign(), { modelPath: '/m.glb', params: { strokeWidth: 0.5 }, poster: { name: 'Hubble', specs: [ 'A 1' ] }, quaternion: [ 0, 0, 0, 2 ] } );
assert.equal( d.params.strokeWidth, 0.5 ); assert.equal( d.params.projectionStyle, 'plotter', 'untouched keys keep their defaults' );
assert.deepEqual( d.quaternion, [ 0, 0, 0, 1 ], 'quaternion is normalised' );
assert.deepEqual( defaultDesign().poster.specs, [], 'merging never mutates the defaults' );
assert.throws( () => mergeDesign( defaultDesign(), { params: { strokeWdith: 0.5 } } ), /unknown design field: params.strokeWdith/ );
assert.doesNotThrow( () => mergeDesign( defaultDesign(), { params: { someOldDial: 1 }, legacy: true }, false ), 'old files load leniently' );
assert.throws( () => mergeDesign( defaultDesign(), { poster: { sheet: [ 297 ] } } ), /poster.sheet/ );
assert.throws( () => mergeDesign( defaultDesign(), { params: { strokeWidth: 5 } } ), /pen/ );
assert.throws( () => mergeDesign( defaultDesign(), { quaternion: [ 0, 0, 0, 0 ] } ), /quaternion/ );

// views accept presets, euler angles or quaternions and are stored normalised
const multi = mergeDesign( defaultDesign(), { views: [ { view: 'left', label: 'Side' }, { euler: [ 90, 0, 0 ] }, { quaternion: [ 0, 0, 0, 3 ], scale: 0.5 } ] } );
assert.deepEqual( multi.views.map( v => v.label ), [ 'Side', '', '' ] );
assert.deepEqual( multi.views[ 2 ], { quaternion: [ 0, 0, 0, 1 ], label: '', scale: 0.5 } );
assert.deepEqual( defaultDesign().views, [], 'no views means the single working orientation' );
assert.throws( () => mergeDesign( defaultDesign(), { views: [ { view: 'sideways' } ] } ), /not a preset/ );
assert.throws( () => mergeDesign( defaultDesign(), { views: [ { view: 'top', scale: 3 } ] } ), /scale/ );
assert.throws( () => mergeDesign( defaultDesign(), { views: [ {} ] } ), /needs a quaternion/ );
assert.throws( () => mergeDesign( defaultDesign(), { views: Array( 7 ).fill( { view: 'top' } ) } ), /at most 6/ );
assert.throws( () => mergeDesign( defaultDesign(), { poster: { orientation: 'sideways' } } ), /orientation/ );

const close = ( a, b ) => a.every( ( n, i ) => Math.abs( n - b[ i ] ) < 1e-9 ) || a.every( ( n, i ) => Math.abs( n + b[ i ] ) < 1e-9 );
assert( close( eulerToQuaternion( 0, 180, 0 ), VIEWS.back ) && close( eulerToQuaternion( 90, 0, 0 ), VIEWS.top ) );
assert( close( qmul( VIEWS.left, VIEWS.right ), [ 0, 0, 0, 1 ] ), 'left and right are inverse turns' );
// front view: the sidecar looks down, so the model is tipped a quarter turn about X
assert( close( projectionQuaternion( VIEWS.front ), [ - Math.SQRT1_2, 0, 0, Math.SQRT1_2 ] ) );
// a view is named after the preset it matches (either sign of the quaternion), and not otherwise
assert.equal( viewName( VIEWS.front ), 'Front' );
assert.equal( viewName( VIEWS[ 'iso-front-left' ].map( n => - n ) ), 'Front left' );
assert.equal( viewName( eulerToQuaternion( 10, 20, 30 ) ), '' );

console.log( 'design: merge, validation and view maths passed' );
