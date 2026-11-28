// sectionr frontend — display only. All heavy lifting (loading full-res models,
// decimation, edge projection) runs in the Deno sidecar; this just shows a proxy
// to position, and previews the projected line segments the sidecar returns.
//
// Two panes: left = 3D positioning (drag rotates the MODEL, camera is fixed —
// no orbit). Right = flat projection preview, looking straight down the print
// plane. The projection is taken from the left view's camera plane, so what you
// compose is what you get.
import {
	Scene,
	WebGLRenderer,
	OrthographicCamera,
	Group,
	Mesh,
	MeshStandardMaterial,
	BufferGeometry,
	BufferAttribute,
	DirectionalLight,
	AmbientLight,
	Box3,
	Vector3,
	Quaternion,
} from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { open, save } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { plotEstimate, formatDuration } from './plotter.js';
import { curvesPath } from './linework.js';
import { DEFAULT_PARAMS, DEFAULT_POSTER, SHEETS, VIEWS, viewName } from './design.js';
import LineworkWorker from './linework.worker.js?worker&inline'; // inlined: no worker fetch through the app's custom URL scheme

const API = 'http://127.0.0.1:8787';

// Maps the camera's view frame into the sidecar's "project down world +Y onto
// XZ" frame: view depth (Z) -> world Y (projection axis), view up (Y) -> world
// -Z. SVG uses +Z downward; the preview camera looks down +Y with -Z up.
// ponytail: if visible & hidden edges come out swapped, negate this angle.
const PROJ_SWAP = new Quaternion().setFromAxisAngle( new Vector3( 1, 0, 0 ), - Math.PI / 2 );

const params = structuredClone( DEFAULT_PARAMS ); // projection, pen and colours (see design.js)
const poster = structuredClone( DEFAULT_POSTER ); // sheet, name and facts
let views = []; // orientations drawn on the poster; empty = the one in the 3D view
let groups = []; // [{ name, tris }] of the loaded model

let needsRender = false, previewNeedsRender = false;
let renderer, camera, scene, group, model, gizmo, viewSize = 1, modelPath = null;
let rawVis = null, rawHid = null;          // last raw projected segments from the sidecar
let rawParts = [];                         // [{ name, vis: [start, floats], hid: [start, floats] }] ranges into rawVis/rawHid
let visCurves = [], hidCurves = [];
let visPolys = [], hidPolys = [], printBounds = null, maxDim = 1; // cleaned strokes (XZ)
let previewRenderer, previewCamera, previewScene, projection, drawThrough;
let view, preview, outputContainer;

init();
// dev-only hooks so the section tab can be driven from a plain browser (no Tauri dialogs)
if ( import.meta.env.DEV ) window.sectionr = { loadModelFromPath, generate, params, poster, views: () => views, group: () => group, rebuildLines, applyDesign, currentDesign };

function init() {

	outputContainer = document.getElementById( 'output' );
	view = document.getElementById( 'view' );
	preview = document.getElementById( 'preview' );

	// --- positioning view (3D) ---
	renderer = new WebGLRenderer( { antialias: true } );
	renderer.setPixelRatio( window.devicePixelRatio );
	renderer.setSize( view.clientWidth, view.clientHeight );
	renderer.setClearColor( 0x141414, 1 );
	view.appendChild( renderer.domElement );

	scene = new Scene();
	const light = new DirectionalLight( 0xffffff, 3.5 );
	light.position.set( 1, 2, 3 );
	scene.add( light, new AmbientLight( 0xb0bec5, 0.5 ) );

	group = new Group();
	scene.add( group );

	// camera fixed on +Z looking down -Z (identity orientation) — keeps the
	// arcball axes aligned with screen axes and the projection math trivial.
	// orthographic so the positioning view has no perspective distortion.
	camera = new OrthographicCamera( - 1, 1, 1, - 1, 0.01, 1e6 );
	camera.position.set( 0, 0, 5 );

	// rotation gimbal — attaches to the model group; rings give precise per-axis
	// orientation. Coexists with the arcball (arcball skips grabs on a gizmo ring).
	gizmo = new TransformControls( camera, renderer.domElement );
	gizmo.setMode( 'rotate' );
	gizmo.addEventListener( 'change', () => needsRender = true );
	gizmo.addEventListener( 'dragging-changed', ( e ) => { if ( ! e.value ) scheduleGenerate(); } );
	scene.add( gizmo.getHelper() );

	// --- projection preview (flat, top-down ortho — white = paper) ---
	previewRenderer = new WebGLRenderer( { antialias: true } );
	previewRenderer.setPixelRatio( window.devicePixelRatio );
	previewRenderer.setSize( preview.clientWidth, preview.clientHeight );
	previewRenderer.setClearColor( params.previewBg, 1 );
	preview.appendChild( previewRenderer.domElement );

	previewScene = new Scene();
	projection = makeFatLine( params.visibleColor );
	drawThrough = makeFatLine( params.hiddenColor );
	previewScene.add( projection, drawThrough );

	previewCamera = new OrthographicCamera( - 1, 1, 1, - 1, 0.01, 1e7 );
	previewCamera.up.set( 0, 0, - 1 ); // world -Z is up; SVG +Z points down

	// zoom the projection preview with the wheel
	const pv = previewRenderer.domElement;
	pv.addEventListener( 'wheel', ( e ) => {

		e.preventDefault();
		previewCamera.zoom = Math.max( 0.2, previewCamera.zoom * ( 1 - e.deltaY * 0.001 ) );
		previewCamera.updateProjectionMatrix();
		updateLineWidth();

	}, { passive: false } );

	// drag to pan the preview (along the print plane: world X/Z), scaled by zoom
	let panning = false, px = 0, py = 0;
	pv.addEventListener( 'pointerdown', ( e ) => { panning = true; px = e.clientX; py = e.clientY; pv.setPointerCapture( e.pointerId ); } );
	pv.addEventListener( 'pointermove', ( e ) => {

		if ( ! panning ) return;
		const perPx = ( previewCamera.right - previewCamera.left ) / previewCamera.zoom / pv.clientWidth;
		previewCamera.position.x -= ( e.clientX - px ) * perPx;
		previewCamera.position.z -= ( e.clientY - py ) * perPx; // up=-Z, so screen-down -> +z
		px = e.clientX; py = e.clientY;
		previewNeedsRender = true;

	} );
	const endPan = () => panning = false;
	pv.addEventListener( 'pointerup', endPan );
	pv.addEventListener( 'pointercancel', endPan );

	bindUI();
	attachArcball();
	attachDivider();

	window.addEventListener( 'resize', resize );
	render();

}

function fmtBudget( v ) { return v >= 1e6 ? `${ ( v / 1e6 ).toFixed( 1 ) }M` : `${ ( v / 1000 ) | 0 }k`; }
function $( id ) { return document.getElementById( id ); }

// push every params value into its control + dependent display. Called on
// startup and after loading a config, so the UI always reflects params.
function syncUI() {

	for ( const id of [ 'displayDrawThroughProjection', 'includeIntersectionEdges', 'smoothCurves', 'visibilityCullMeshes', 'decimate', 'autoGenerate' ] ) $( id ).checked = params[ id ];
	$( 'angleThreshold' ).value = params.angleThreshold;
	$( 'angleVal' ).textContent = params.angleThreshold;
	$( 'projectionStyle' ).value = params.projectionStyle;
	$( 'angleThreshold' ).disabled = params.projectionStyle !== 'detailed';
	$( 'includeIntersectionEdges' ).disabled = params.projectionStyle !== 'detailed';
	$( 'smooth' ).value = params.smooth;
	$( 'smoothVal' ).textContent = params.smooth;
	$( 'simplifyBudget' ).value = params.simplifyBudget;
	$( 'budgetVal' ).textContent = fmtBudget( params.simplifyBudget );
	$( 'visibleColor' ).value = params.visibleColor;
	$( 'hiddenColor' ).value = params.hiddenColor;
	projection.material.color.set( params.visibleColor );
	drawThrough.material.color.set( params.hiddenColor );
	$( 'strokeWidth' ).value = params.strokeWidth;
	$( 'widthVal' ).textContent = params.strokeWidth.toFixed( 2 );
	$( 'minLineFrac' ).value = params.minLineFrac;
	$( 'minLineVal' ).textContent = params.minLineFrac.toFixed( 1 );
	$( 'simplifyFrac' ).value = params.simplifyFrac;
	$( 'simplifyVal' ).textContent = params.simplifyFrac.toFixed( 2 );
	$( 'previewBg' ).value = params.previewBg;
	previewRenderer.setClearColor( params.previewBg, 1 );
	renderGroups();
	preview.style.background = params.previewBg;
	$( 'sheetW' ).value = poster.sheet[ 0 ]; $( 'sheetH' ).value = poster.sheet[ 1 ];
	$( 'orientation' ).value = poster.orientation;
	renderViews();
	$( 'sheetPreset' ).value = Object.values( SHEETS ).some( s => s.join() === poster.sheet.join() ) ? poster.sheet.join( ',' ) : '';
	$( 'posterName' ).value = poster.name; $( 'posterShort' ).value = poster.shortName;
	$( 'posterIndex' ).value = poster.index; $( 'posterCategory' ).value = poster.category;
	if ( document.activeElement !== $( 'posterSpecs' ) ) $( 'posterSpecs' ).value = poster.specs.join( '\n' );
	needsRender = previewNeedsRender = true;

}

// re-project shortly after the last part toggle: the cached projection lacks
// surfaces that hidden parts were covering, and parts left out of it entirely.
let regenTimer;
function scheduleGenerate() {

	clearTimeout( regenTimer );
	if ( ! params.autoGenerate || ! model ) return;
	regenTimer = setTimeout( () => $( 'regenerate' ).disabled ? scheduleGenerate() : generate(), 600 );

}

// one checkbox per model part; unticked parts are sent as hiddenGroups
function renderGroups() {

	$( 'parts' ).style.display = groups.length > 1 ? '' : 'none';
	const filter = $( 'partsFilter' ).value.trim().toLowerCase();
	$( 'groups' ).replaceChildren( ...groups.filter( g => ! filter || g.name.toLowerCase().includes( filter ) ).map( ( { name, tris } ) => {

		const div = document.createElement( 'div' ), input = document.createElement( 'input' ), label = document.createElement( 'label' );
		div.className = 'check';
		input.type = 'checkbox';
		input.checked = ! params.hiddenGroups.includes( name );
		input.addEventListener( 'change', () => {

			params.hiddenGroups = params.hiddenGroups.filter( n => n !== name );
			if ( ! input.checked ) params.hiddenGroups.push( name );
			scheduleRebuild();     // instant, from the cached projection
			scheduleGenerate();    // then fill in what the hidden part was covering

		} );
		label.textContent = `${ name || '(unnamed)' } · ${ fmtBudget( tris ) }`;
		label.dataset.name = name;
		label.title = `${ tris.toLocaleString() } triangles`;
		label.addEventListener( 'click', () => input.click() );
		div.append( input, label );
		return div;

	} ) );

}

function bindUI() {

	const bindCheck = ( id, onChange ) => $( id ).addEventListener( 'change', () => { params[ id ] = $( id ).checked; if ( onChange ) onChange(); } );

	bindCheck( 'displayDrawThroughProjection', () => { previewNeedsRender = true; if ( params.displayDrawThroughProjection && ! hidPolys.length ) scheduleRebuild(); } ); // hidden ink is cleaned only when shown
	bindCheck( 'includeIntersectionEdges', scheduleGenerate );
	bindCheck( 'autoGenerate' );
	bindCheck( 'smoothCurves', scheduleRebuild );
	bindCheck( 'visibilityCullMeshes', scheduleGenerate );
	bindCheck( 'decimate', scheduleGenerate );

	$( 'projectionStyle' ).addEventListener( 'change', ( e ) => {

		params.projectionStyle = e.target.value;
		$( 'angleThreshold' ).disabled = params.projectionStyle !== 'detailed';
		$( 'includeIntersectionEdges' ).disabled = params.projectionStyle !== 'detailed';
		scheduleGenerate();

	} );
	$( 'angleThreshold' ).addEventListener( 'input', ( e ) => { params.angleThreshold = + e.target.value; $( 'angleVal' ).textContent = e.target.value; scheduleGenerate(); } );
	$( 'smooth' ).addEventListener( 'input', ( e ) => { params.smooth = + e.target.value; $( 'smoothVal' ).textContent = e.target.value; scheduleGenerate(); } );
	$( 'simplifyBudget' ).addEventListener( 'input', ( e ) => { params.simplifyBudget = + e.target.value; $( 'budgetVal' ).textContent = fmtBudget( params.simplifyBudget ); if ( params.decimate ) scheduleGenerate(); } );

	const bindColor = ( id, line ) => $( id ).addEventListener( 'input', ( e ) => { params[ id ] = e.target.value; line.material.color.set( e.target.value ); previewNeedsRender = true; pushDesign(); refreshPoster(); } );
	bindColor( 'visibleColor', projection );
	bindColor( 'hiddenColor', drawThrough );

	$( 'strokeWidth' ).addEventListener( 'input', ( e ) => { params.strokeWidth = + e.target.value; $( 'widthVal' ).textContent = params.strokeWidth.toFixed( 2 ); updateLineWidth(); scheduleRebuild(); } ); // gap bridging follows the pen width
	$( 'minLineFrac' ).addEventListener( 'input', ( e ) => { params.minLineFrac = + e.target.value; $( 'minLineVal' ).textContent = params.minLineFrac.toFixed( 1 ); scheduleRebuild(); } );
	$( 'simplifyFrac' ).addEventListener( 'input', ( e ) => { params.simplifyFrac = + e.target.value; $( 'simplifyVal' ).textContent = params.simplifyFrac.toFixed( 2 ); scheduleRebuild(); } );
	$( 'previewBg' ).addEventListener( 'change', ( e ) => { params.previewBg = e.target.value; previewRenderer.setClearColor( params.previewBg, 1 ); preview.style.background = params.previewBg; previewNeedsRender = true; pushDesign(); } );

	$( 'open' ).addEventListener( 'click', openModel );

	// orientation snaps (absolute view) + flips (relative 180° turn about a world axis)
	const AX = new Vector3( 1, 0, 0 ), AY = new Vector3( 0, 1, 0 ), AZ = new Vector3( 0, 0, 1 ), _q = new Quaternion();
	const snap = ( fn ) => () => { if ( ! model ) return; fn(); needsRender = true; scheduleGenerate(); };
	$( 'snapFront' ).addEventListener( 'click', snap( () => group.quaternion.identity() ) );
	$( 'snapBack' ).addEventListener( 'click', snap( () => group.quaternion.setFromAxisAngle( AY, Math.PI ) ) );
	$( 'snapRight' ).addEventListener( 'click', snap( () => group.quaternion.setFromAxisAngle( AY, - Math.PI / 2 ) ) );
	$( 'snapLeft' ).addEventListener( 'click', snap( () => group.quaternion.setFromAxisAngle( AY, Math.PI / 2 ) ) );
	$( 'snapTop' ).addEventListener( 'click', snap( () => group.quaternion.setFromAxisAngle( AX, Math.PI / 2 ) ) );
	$( 'snapDown' ).addEventListener( 'click', snap( () => group.quaternion.setFromAxisAngle( AX, - Math.PI / 2 ) ) );
	for ( const b of document.querySelectorAll( '[data-view]' ) ) b.addEventListener( 'click', snap( () => group.quaternion.fromArray( VIEWS[ b.dataset.view ] ) ) );
	// sidebar sections fold away, and stay folded next time
	for ( const d of document.querySelectorAll( 'details.sec' ) ) {

		d.open = localStorage.getItem( d.id ) !== 'closed';
		d.addEventListener( 'toggle', () => localStorage.setItem( d.id, d.open ? 'open' : 'closed' ) );

	}
	const flip = ( axis ) => snap( () => group.quaternion.premultiply( _q.setFromAxisAngle( axis, Math.PI ) ) );
	$( 'flipX' ).addEventListener( 'click', flip( AX ) );
	$( 'flipY' ).addEventListener( 'click', flip( AY ) );
	$( 'flipZ' ).addEventListener( 'click', flip( AZ ) );
	$( 'regenerate' ).addEventListener( 'click', generate );

	// poster fields: every edit updates the design, the sidecar and the composed sheet
	const posterChanged = () => { pushDesign(); refreshPoster(); };
	for ( const [ name, size ] of Object.entries( SHEETS ) ) $( 'sheetPreset' ).add( new Option( `${ name } · ${ size.join( ' × ' ) }`, size.join( ',' ) ) );
	$( 'sheetPreset' ).add( new Option( 'Custom', '' ) );
	$( 'sheetPreset' ).addEventListener( 'change', ( e ) => { if ( e.target.value ) { poster.sheet = e.target.value.split( ',' ).map( Number ); syncUI(); posterChanged(); } } );
	for ( const [ id, at ] of [ [ 'sheetW', 0 ], [ 'sheetH', 1 ] ] ) $( id ).addEventListener( 'change', ( e ) => { const v = + e.target.value; if ( v >= 100 && v <= 1500 ) { poster.sheet[ at ] = v; syncUI(); posterChanged(); } else syncUI(); } );
	for ( const [ id, key ] of [ [ 'posterName', 'name' ], [ 'posterShort', 'shortName' ], [ 'posterIndex', 'index' ], [ 'posterCategory', 'category' ] ] ) $( id ).addEventListener( 'input', ( e ) => { poster[ key ] = e.target.value; posterChanged(); } );
	$( 'posterSpecs' ).addEventListener( 'input', ( e ) => { poster.specs = e.target.value.split( '\n' ).map( l => l.trim() ).filter( Boolean ); posterChanged(); } );
	$( 'posterView' ).addEventListener( 'change', refreshPoster );
	$( 'orientation' ).addEventListener( 'change', ( e ) => { poster.orientation = e.target.value; posterChanged(); } );
	$( 'addView' ).addEventListener( 'click', () => { if ( ! model || views.length >= 6 ) return; views.push( { quaternion: group.quaternion.toArray(), label: '', scale: 1 } ); renderViews(); posterChanged(); } );
	followDesign();
	$( 'partsFilter' ).addEventListener( 'input', renderGroups );
	// All / None act on the parts currently listed (so a filter scopes them)
	const setListed = hide => () => {

		const listed = [ ...$( 'groups' ).querySelectorAll( 'label' ) ].map( l => l.dataset.name );
		params.hiddenGroups = hide ? [ ...new Set( [ ...params.hiddenGroups, ...listed ] ) ] : params.hiddenGroups.filter( n => ! listed.includes( n ) );
		renderGroups(); scheduleRebuild(); scheduleGenerate();

	};
	$( 'partsAll' ).addEventListener( 'click', setListed( false ) );
	$( 'partsNone' ).addEventListener( 'click', setListed( true ) );
	$( 'downloadSVG' ).addEventListener( 'click', downloadSVG );
	$( 'saveConfig' ).addEventListener( 'click', saveConfig );
	$( 'loadConfig' ).addEventListener( 'click', loadConfig );

	syncUI();

}

// drag the middle divider to resize the two panes
function attachDivider() {

	const divider = document.getElementById( 'divider' );
	const app = document.getElementById( 'app' );
	let dragging = false;

	divider.addEventListener( 'pointerdown', ( e ) => { dragging = true; divider.setPointerCapture( e.pointerId ); e.preventDefault(); } );
	divider.addEventListener( 'pointermove', ( e ) => {

		if ( ! dragging ) return;
		const rect = app.getBoundingClientRect();
		const panelW = document.getElementById( 'panel' ).offsetWidth;
		const w = Math.max( 200, Math.min( e.clientX - rect.left, rect.width - panelW - 200 ) );
		view.style.flex = `0 0 ${ w }px`;
		resize();

	} );
	const stop = () => dragging = false;
	divider.addEventListener( 'pointerup', stop );
	divider.addEventListener( 'pointercancel', stop );

}

// --- arcball: drag rotates the model, camera stays put ----------------------

function attachArcball() {

	const el = renderer.domElement;
	let dragging = false;
	const startVec = new Vector3(), baseQuat = new Quaternion(), dq = new Quaternion();

	const sphere = ( e ) => {

		const r = el.getBoundingClientRect();
		const x = ( ( e.clientX - r.left ) / r.width ) * 2 - 1;
		const y = - ( ( ( e.clientY - r.top ) / r.height ) * 2 - 1 );
		const l2 = x * x + y * y;
		return new Vector3( x, y, l2 <= 1 ? Math.sqrt( 1 - l2 ) : 0 ).normalize();

	};

	el.addEventListener( 'pointerdown', ( e ) => {

		if ( ! model || gizmo.axis ) return; // gizmo.axis set => pointer is over a rotation ring
		dragging = true;
		startVec.copy( sphere( e ) );
		baseQuat.copy( group.quaternion );
		el.setPointerCapture( e.pointerId );

	} );
	el.addEventListener( 'pointermove', ( e ) => {

		if ( ! dragging ) return;
		dq.setFromUnitVectors( startVec, sphere( e ) );
		group.quaternion.copy( dq ).multiply( baseQuat );
		needsRender = true;

	} );
	const stop = () => { if ( dragging ) scheduleGenerate(); dragging = false; };
	el.addEventListener( 'pointerup', stop );
	el.addEventListener( 'pointercancel', stop );

	el.addEventListener( 'wheel', ( e ) => {

		e.preventDefault();
		camera.zoom = Math.max( 0.05, camera.zoom * ( 1 - e.deltaY * 0.001 ) );
		camera.updateProjectionMatrix();
		needsRender = true;

	}, { passive: false } );

}

// orientation to send the sidecar: the model as the camera sees it, remapped
// into the projection frame. camera is fixed, but read live so this still holds
// if the camera ever moves.
function viewportQuaternion() {

	const camInv = camera.quaternion.clone().invert();
	return PROJ_SWAP.clone().multiply( camInv ).multiply( group.quaternion );

}

// --- sidecar client --------------------------------------------------------

async function openModel() {

	const path = await open( { multiple: false, filters: [ { name: '3D model', extensions: [ 'glb', 'gltf', 'stl', 'obj' ] } ] } );
	if ( path ) await loadModelFromPath( path );

}

// load a model into the sidecar by path, show its proxy. Returns true on success.
async function loadModelFromPath( path, project = true ) {

	$( 'viewLoader' ).classList.add( 'on' );
	outputContainer.innerText = 'Loading…';
	try {

		let res;
		try {

			res = await fetch( `${ API }/load`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify( { path } ) } );

		} catch ( e ) {

			outputContainer.innerText = `Sidecar unreachable — is it running? (${ e.message })`;
			return false;

		}

		if ( ! res.ok ) { outputContainer.innerText = `Load failed: ${ await res.text() }`; return false; }

		const fullTris = Number( res.headers.get( 'X-Full-Tris' ) ) || 0;
		setModel( decodeProxy( await res.arrayBuffer() ) );
		rawVis = rawHid = null;
		modelPath = path;
		params.hiddenGroups = [];
		views = [];
		groups = await ( await fetch( `${ API }/groups` ) ).json();
		renderGroups();
		if ( project ) scheduleGenerate();
		$( 'downloadSVG' ).disabled = true;
		outputContainer.innerText = `Loaded ${ fullTris.toLocaleString() } tris`;
		return true;

	} finally {

		$( 'viewLoader' ).classList.remove( 'on' );

	}

}

// --- config: save/restore the full setup (model + orientation + all dials) ---

async function saveConfig() {

	if ( ! model || ! modelPath ) { outputContainer.innerText = 'Load a model first'; return; }

	const config = currentDesign();
	const path = await save( { defaultPath: 'sectionr-config.json', filters: [ { name: 'Config', extensions: [ 'json' ] } ] } );
	if ( ! path ) return;
	try {

		await invoke( 'save_svg', { path, content: JSON.stringify( config, null, 2 ) } );
		outputContainer.innerText = `Saved config ${ path }`;

	} catch ( e ) {

		outputContainer.innerText = `Save failed: ${ e }`;

	}

}

async function loadConfig() {

	const path = await open( { multiple: false, filters: [ { name: 'Config', extensions: [ 'json' ] } ] } );
	if ( ! path ) return;

	let config;
	try {

		config = JSON.parse( await invoke( 'read_file', { path } ) );

	} catch ( e ) {

		outputContainer.innerText = `Bad config: ${ e }`;
		return;

	}

	await applyDesign( config );

}

// --- the design document: one object the app, the sidecar and MCP clients share ---

function currentDesign() {

	return { modelPath, quaternion: group.quaternion.toArray(), views, params, poster };

}

// Take on a whole design (from a saved file or pushed by an MCP client), then
// recreate the projection from it.
let applyingDesign = false;
async function applyDesign( d ) {

	applyingDesign = true; // our own controls change below; do not echo that back to the sidecar
	clearTimeout( pushTimer );
	try {

		if ( d.modelPath && d.modelPath !== modelPath && ! await loadModelFromPath( d.modelPath, false ) ) return; // resets group.quaternion to identity
		Object.assign( params, d.params || {} );
		Object.assign( poster, d.poster || {} );
		views = structuredClone( d.views || [] );
		syncUI();
		if ( d.quaternion && model ) group.quaternion.fromArray( d.quaternion );
		needsRender = true;
		if ( model ) await generate();

	} finally {

		applyingDesign = false;

	}

}

// tell the sidecar what the app is showing, so an MCP client can pick it up
let pushTimer;
function pushDesign() {

	if ( applyingDesign || ! modelPath ) return;
	clearTimeout( pushTimer );
	pushTimer = setTimeout( () => fetch( `${ API }/design`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify( currentDesign() ) } ).catch( () => {} ), 250 );

}

// follow changes an MCP client makes; EventSource reconnects if the sidecar restarts
function followDesign() {

	new EventSource( `${ API }/design/events` ).onmessage = ( e ) => applyDesign( JSON.parse( e.data ).design );
	fetch( `${ API }/design` ).then( r => r.json() ).then( ( { design } ) => { if ( design.modelPath && ! modelPath ) applyDesign( design ); } ).catch( () => {} );

}

// The views drawn on the poster: a label, buttons to move it up or down the order,
// one to look from that view again, and one to drop it. With none listed the poster shows the 3D view's orientation.
function renderViews() {

	$( 'viewHint' ).style.display = views.length ? 'none' : '';
	$( 'viewNames' ).style.display = views.length ? '' : 'none';
	$( 'viewList' ).replaceChildren( ...views.map( ( v, i ) => {

		const row = document.createElement( 'div' ), label = document.createElement( 'input' );
		const [ up, down, show, drop ] = [ '↑', '↓', 'Show', '✕' ].map( t => { const b = document.createElement( 'button' ); b.type = 'button'; b.textContent = t; return b; } );
		row.className = 'row';
		label.type = 'text'; label.value = v.label; label.placeholder = viewName( v.quaternion ) || `View ${ i + 1 }`; label.setAttribute( 'aria-label', `View ${ i + 1 } name` );
		label.addEventListener( 'input', () => { v.label = label.value; pushDesign(); refreshPoster(); } );
		show.addEventListener( 'click', () => { group.quaternion.fromArray( v.quaternion ); needsRender = true; scheduleGenerate(); } );
		drop.addEventListener( 'click', () => { views.splice( i, 1 ); renderViews(); pushDesign(); refreshPoster(); } );
		// the order of the list is the order on the sheet, so a view can be moved up or down
		const move = to => () => { views.splice( to, 0, views.splice( i, 1 )[ 0 ] ); renderViews(); pushDesign(); refreshPoster(); };
		up.title = 'Move up'; up.setAttribute( 'aria-label', `Move view ${ i + 1 } up` ); up.disabled = i === 0; up.addEventListener( 'click', move( i - 1 ) );
		down.title = 'Move down'; down.setAttribute( 'aria-label', `Move view ${ i + 1 } down` ); down.disabled = i === views.length - 1; down.addEventListener( 'click', move( i + 1 ) );
		drop.title = 'Remove'; drop.setAttribute( 'aria-label', `Remove view ${ i + 1 }` );
		row.append( label, up, down, show, drop );
		return row;

	} ) );

}

// --- poster view: the sidecar composes the sheet (drawing + name, facts, ticks) ---

let posterTimer, posterSvg = null, posterSeq = 0;
function refreshPoster() {

	$( 'posterImg' ).style.display = $( 'posterView' ).checked ? 'block' : 'none';
	clearTimeout( posterTimer );
	if ( ! $( 'posterView' ).checked || ! modelPath ) return;
	posterTimer = setTimeout( async () => {

		const seq = ++ posterSeq;
		try {

			const res = await fetch( `${ API }/compose`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify( currentDesign() ) } );
			if ( seq !== posterSeq ) return;
			if ( ! res.ok ) { outputContainer.innerText = `Poster failed: ${ ( await res.text() ).split( '\n' )[ 0 ] }`; return; }
			const { svg, summary } = await res.json();
			posterSvg = svg;
			URL.revokeObjectURL( $( 'posterImg' ).src );
			$( 'posterImg' ).src = URL.createObjectURL( new Blob( [ svg ], { type: 'image/svg+xml' } ) );
			outputContainer.innerText = `Poster ${ summary.sheetMm.join( ' × ' ) } mm, ${ summary.views } ${ summary.views > 1 ? 'views' : 'view' } · ${ summary.strokes.toLocaleString() } strokes · ${ summary.inkMetres } m ink · ~${ summary.estimatedPlotTime } · name: ${ summary.name.rule }`;
			$( 'downloadSVG' ).disabled = false;

		} catch ( e ) {

			if ( seq === posterSeq ) outputContainer.innerText = `Poster failed: ${ e.message }`;

		}

	}, 200 );

}

async function generate() {

	if ( ! model ) return;
	pushDesign();

	const btn = document.getElementById( 'regenerate' );
	btn.disabled = true;
	$( 'previewLoader' ).classList.add( 'on' );
	outputContainer.innerText = 'Projecting…';

	const q = viewportQuaternion();
	try {

		const res = await fetch( `${ API }/project`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify( {
				quaternion: [ q.x, q.y, q.z, q.w ],
				projectionStyle: params.projectionStyle,
				angleThreshold: params.angleThreshold,
				includeIntersectionEdges: params.includeIntersectionEdges,
				visibilityCull: params.visibilityCullMeshes,
				simplifyBudget: params.decimate ? params.simplifyBudget : 0,
				smooth: params.smooth,
				hiddenGroups: params.hiddenGroups,
			} ),
		} );

		if ( ! res.ok ) { outputContainer.innerText = `Projection failed: ${ await res.text() }`; return; }

		const fitPreview = rawVis === null;
		const { vis, hid, parts } = decodeProject( await res.arrayBuffer() );
		rawVis = vis; rawHid = hid; rawParts = parts;
		await rebuildLines( fitPreview ); // dedupe + stitch + speckle-filter, then draw

	} catch ( e ) {

		outputContainer.innerText = `Projection error: ${ e.message }`;

	} finally {

		btn.disabled = false;
		if ( ! cleanupBusy ) $( 'previewLoader' ).classList.remove( 'on' ); // a newer cleanup may still own the spinner

	}

}

// proxy: [u32 vertCount][u32 indexCount][f32 positions][u32 index]
function decodeProxy( buf ) {

	const dv = new DataView( buf );
	const vertCount = dv.getUint32( 0, true );
	const indexCount = dv.getUint32( 4, true );
	const pos = new Float32Array( buf, 8, vertCount * 3 ).slice();
	const idx = new Uint32Array( buf, 8 + vertCount * 12, indexCount ).slice();
	const g = new BufferGeometry();
	g.setAttribute( 'position', new BufferAttribute( pos, 3 ) );
	g.setIndex( new BufferAttribute( idx, 1 ) );
	g.computeVertexNormals();
	return g;

}

// project: [u32 visFloats][u32 hidFloats][f32 vis][f32 hid]
function decodeProject( buf ) {

	const dv = new DataView( buf );
	const jsonLen = dv.getUint32( 0, true ), head = 4 + ( ( jsonLen + 3 ) & ~ 3 );
	const parts = JSON.parse( new TextDecoder().decode( new Uint8Array( buf, 4, jsonLen ) ) );
	const visLen = dv.getUint32( head, true );
	const hidLen = dv.getUint32( head + 4, true );
	return {
		vis: new Float32Array( buf, head + 8, visLen ).slice(),
		hid: new Float32Array( buf, head + 8 + visLen * 4, hidLen ).slice(),
		parts,
	};

}

// --- line cleanup: dedupe duplicate edges, stitch into polylines, drop specks ---

function makeFatLine( color ) {

	const mat = new LineMaterial( { linewidth: 1, alphaToCoverage: true } );
	mat.color.set( color );
	mat.resolution.set( preview.clientWidth, preview.clientHeight );
	return new LineSegments2( new LineSegmentsGeometry(), mat );

}

// XZ bounds of a raw segment array (points are (x,y,z), step 3)
function rawBoundsXZ( arr ) {

	let minX = Infinity, minZ = Infinity, maxX = - Infinity, maxZ = - Infinity;
	for ( let i = 0; i < arr.length; i += 3 ) {

		const x = arr[ i ], z = arr[ i + 2 ];
		if ( x < minX ) minX = x; if ( z < minZ ) minZ = z;
		if ( x > maxX ) maxX = x; if ( z > maxZ ) maxZ = z;

	}

	return { minX, minZ, maxX, maxZ };

}

function polyBoundsXZ( polys ) {

	let minX = Infinity, minZ = Infinity, maxX = - Infinity, maxZ = - Infinity;
	for ( const p of polys ) for ( let i = 0; i < p.length; i += 2 ) {

		if ( p[ i ] < minX ) minX = p[ i ]; if ( p[ i ] > maxX ) maxX = p[ i ];
		if ( p[ i + 1 ] < minZ ) minZ = p[ i + 1 ]; if ( p[ i + 1 ] > maxZ ) maxZ = p[ i + 1 ];

	}

	return isFinite( minX ) ? { minX, minZ, maxX, maxZ } : null;

}

// flatten polylines to segment endpoint pairs in the XZ plane: [x,0,z, x,0,z, ...]
function polysToSegments( polys ) {

	const out = [];
	for ( const p of polys ) for ( let i = 0; i < p.length - 2; i += 2 ) out.push( p[ i ], 0, p[ i + 1 ], p[ i + 2 ], 0, p[ i + 3 ] );
	return out;

}

function setFatLines( obj, polys ) {

	const seg = polysToSegments( polys );
	const g = new LineSegmentsGeometry();
	if ( seg.length ) g.setPositions( seg );
	obj.geometry.dispose();
	obj.geometry = g;

}

// Screen-space strokes avoid world-unit shader precision artifacts on thin lines.
// Convert the physical pen width through the orthographic camera, including zoom.
function updateLineWidth() {

	const pixelsPerUnit = preview.clientHeight * previewCamera.zoom / ( previewCamera.top - previewCamera.bottom );
	const lw = params.strokeWidth * maxDim / 300 * pixelsPerUnit;
	projection.material.linewidth = lw;
	drawThrough.material.linewidth = lw;
	previewNeedsRender = true;

}

// --- stroke cleanup runs in Web Workers: visible and hidden ink in parallel,
// the UI stays live, and a newer request terminates a stale one. ---
let cleanupWorkers = [], cleanupSeq = 0, rebuildTimer, cleanupBusy = false;

function cleanInWorker( raw, opts, onStage ) {

	const worker = new LineworkWorker();
	return new Promise( ( resolve, reject ) => {

		// terminate() never settles a pending promise, so a superseded run must
		// be rejected explicitly or whoever awaits it (generate) hangs forever.
		cleanupWorkers.push( { worker, cancel: () => reject( new Error( 'superseded' ) ) } );
		worker.onmessage = ( { data } ) => { if ( data.stage ) onStage( data.stage ); else { worker.terminate(); resolve( data ); } };
		worker.onerror = e => reject( e.error || new Error( e.message ) );
		worker.postMessage( { raw, ...opts }, [ raw.buffer ] );

	} );

}

// coalesce slider drags and rapid toggles into one cleanup
function scheduleRebuild() {

	clearTimeout( rebuildTimer );
	rebuildTimer = setTimeout( () => rebuildLines( false ), 120 );

}

// reprocess the last raw projection with the current cleanup params (no server round-trip)
async function rebuildLines( fitPreview = true ) {

	if ( ! rawVis ) return;
	pushDesign();
	const seq = ++ cleanupSeq;
	for ( const { worker, cancel } of cleanupWorkers ) { worker.terminate(); cancel(); }
	cleanupWorkers = [];
	cleanupBusy = true;
	// copy (the buffers are transferred) without hidden parts' ranges
	const hidden = new Set( params.hiddenGroups );
	const pick = ( arr, key ) => {

		if ( ! hidden.size ) return arr.slice();
		const kept = rawParts.filter( p => ! hidden.has( p.name ) );
		const out = new Float32Array( kept.reduce( ( n, p ) => n + p[ key ][ 1 ], 0 ) );
		let at = 0;
		for ( const p of kept ) { out.set( arr.subarray( p[ key ][ 0 ], p[ key ][ 0 ] + p[ key ][ 1 ] ), at ); at += p[ key ][ 1 ]; }
		return out;

	};
	const vis = pick( rawVis, 'vis' );
	const hid = params.displayDrawThroughProjection ? pick( rawHid, 'hid' ) : new Float32Array( 0 );
	const b = rawBoundsXZ( vis );
	const rawMaxDim = Math.max( b.maxX - b.minX, b.maxZ - b.minZ, 0 ) || 1;
	const tolerance = rawMaxDim * params.simplifyFrac / 100;
	const opts = {
		eps: rawMaxDim * 1e-4, // 0.03mm at the standard 300mm print size
		minLen: rawMaxDim * params.minLineFrac / 100,
		tolerance,
		smoothCurves: params.smoothCurves,
		epsilon: rawMaxDim * 1e-9,
		gap: params.strokeWidth * rawMaxDim / 300, // one pen width at the 300mm print size
		flatTol: rawMaxDim / 300 * 0.01,
	};
	$( 'previewLoader' ).classList.add( 'on' );
	$( 'downloadSVG' ).disabled = true;
	const stages = {};
	const report = which => stage => {

		stages[ which ] = stage;
		if ( seq === cleanupSeq ) outputContainer.innerText = `Cleaning strokes… ${ Object.entries( stages ).map( ( [ k, v ] ) => `${ k }: ${ v }` ).join( ', ' ) }`;

	};
	try {

		const [ v, h ] = await Promise.all( [
			cleanInWorker( vis, opts, report( 'visible' ) ),
			hid.length ? cleanInWorker( hid, opts, report( 'hidden' ) ) : { curves: [], polys: [] },
		] );
		if ( seq !== cleanupSeq ) return; // superseded by a newer request
		visCurves = v.curves; hidCurves = h.curves;
		visPolys = v.polys; hidPolys = h.polys;

	} catch ( e ) {

		if ( seq === cleanupSeq ) outputContainer.innerText = `Cleanup failed: ${ e.message }`;
		return;

	} finally {

		if ( seq === cleanupSeq ) { cleanupBusy = false; $( 'previewLoader' ).classList.remove( 'on' ); }

	}
	setFatLines( projection, visPolys );
	setFatLines( drawThrough, hidPolys );
	printBounds = polyBoundsXZ( visPolys.length ? visPolys : hidPolys );
	maxDim = printBounds ? Math.max( printBounds.maxX - printBounds.minX, printBounds.maxZ - printBounds.minZ ) || 1 : 1;
	updateLineWidth();
	if ( fitPreview ) framePreview();
	$( 'downloadSVG' ).disabled = visPolys.length === 0;
	const plotted = params.displayDrawThroughProjection ? visPolys.concat( hidPolys ) : visPolys;
	const { penDownMm, penUpMm, seconds } = plotEstimate( plotted, 300 / maxDim );
	outputContainer.innerText = `${ visPolys.length } visible + ${ hidPolys.length } hidden strokes · ~${ formatDuration( seconds ) } to plot (${ ( penDownMm / 1000 ).toFixed( 1 ) } m ink, ${ ( penUpMm / 1000 ).toFixed( 1 ) } m travel, ${ plotted.length } lifts)`;
	refreshPoster();

}

function setModel( geo ) {

	if ( model ) { group.remove( model ); model.geometry.dispose(); }
	model = new Mesh( geo, new MeshStandardMaterial( { color: 0xbfc4cc, flatShading: true } ) );
	group.quaternion.identity();
	group.add( model );
	gizmo.attach( group );

	// model is already centered server-side; frame the ortho camera to its size
	const size = new Box3().setFromObject( model ).getSize( new Vector3() ).length() || 5;
	viewSize = size * 0.6;
	camera.position.set( 0, 0, size * 2 );
	camera.near = 0.01;
	camera.far = size * 10;
	camera.zoom = 1;
	frameMainCamera();
	needsRender = true;

}

// fit the ortho preview camera to the cleaned stroke bounds (in the XZ print plane)
function framePreview() {

	previewNeedsRender = true;
	if ( ! printBounds ) return;
	const { minX, minZ, maxX, maxZ } = printBounds;

	const cx = ( minX + maxX ) / 2, cz = ( minZ + maxZ ) / 2;
	const w = ( maxX - minX ) || 1, h = ( maxZ - minZ ) || 1;
	const aspect = previewRenderer.domElement.clientWidth / previewRenderer.domElement.clientHeight || 1;
	let halfW = w / 2 * 1.1, halfH = h / 2 * 1.1;
	if ( halfW / halfH < aspect ) halfW = halfH * aspect; else halfH = halfW / aspect;

	previewCamera.left = - halfW; previewCamera.right = halfW;
	previewCamera.top = halfH; previewCamera.bottom = - halfH;
	previewCamera.zoom = 1; // a fresh fit resets any wheel zoom
	previewCamera.position.set( cx, Math.max( w, h ) * 2 + 10, cz );
	previewCamera.lookAt( cx, 0, cz );
	previewCamera.updateProjectionMatrix();
	updateLineWidth();

}

// fit the main ortho frustum to viewSize and the current view aspect
function frameMainCamera() {

	const aspect = view.clientWidth / view.clientHeight || 1;
	camera.left = - viewSize * aspect; camera.right = viewSize * aspect;
	camera.top = viewSize; camera.bottom = - viewSize;
	camera.updateProjectionMatrix();

}

function resize() {

	frameMainCamera();
	renderer.setSize( view.clientWidth, view.clientHeight );
	previewRenderer.setSize( preview.clientWidth, preview.clientHeight );
	projection.material.resolution.set( preview.clientWidth, preview.clientHeight );
	drawThrough.material.resolution.set( preview.clientWidth, preview.clientHeight );
	framePreview();
	needsRender = true;

}

// --- SVG export (the same fitted curves shown in the preview) ---
async function downloadSVG() {

	if ( $( 'posterView' ).checked && posterSvg ) {

		const file = await save( { defaultPath: `${ ( poster.shortName || poster.name || 'poster' ).toLowerCase().replace( /[^a-z0-9]+/g, '-' ) }.svg`, filters: [ { name: 'SVG', extensions: [ 'svg' ] } ] } );
		if ( ! file ) return;
		try { await invoke( 'save_svg', { path: file, content: posterSvg } ); outputContainer.innerText = `Saved ${ file }`; } catch ( e ) { outputContainer.innerText = `Save failed: ${ e }`; }
		return;

	}
	if ( ! visPolys.length ) return;
	const exportHidden = params.displayDrawThroughProjection && hidPolys.length > 0;

	// paper-space bounds: sx = x, sy = z (matches the preview)
	const all = exportHidden ? visPolys.concat( hidPolys ) : visPolys;
	let minSx = Infinity, minSy = Infinity, maxSx = - Infinity, maxSy = - Infinity;
	for ( const p of all ) for ( let i = 0; i < p.length; i += 2 ) {

		const sx = p[ i ], sy = p[ i + 1 ];
		if ( sx < minSx ) minSx = sx; if ( sx > maxSx ) maxSx = sx;
		if ( sy < minSy ) minSy = sy; if ( sy > maxSy ) maxSy = sy;

	}

	const w = maxSx - minSx, h = maxSy - minSy;
	if ( ! isFinite( w ) || w <= 0 || h <= 0 ) return;

	const mm = 300 / Math.max( w, h );        // model units -> mm on paper
	const stroke = params.strokeWidth / mm;    // pen width (mm) -> viewBox units
	const cap = ' stroke-linecap="round" stroke-linejoin="round"';

	const visPath = `<path d="${ curvesPath( visCurves, minSx, minSy ) }" fill="none" stroke="${ params.visibleColor }" stroke-width="${ stroke.toFixed( 5 ) }"${ cap }/>`;
	const hidPath = exportHidden ? `\n  <path d="${ curvesPath( hidCurves, minSx, minSy ) }" fill="none" stroke="${ params.hiddenColor }" stroke-width="${ stroke.toFixed( 5 ) }"${ cap }/>` : '';

	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ ( w * mm ).toFixed( 2 ) }mm" height="${ ( h * mm ).toFixed( 2 ) }mm" viewBox="0 0 ${ w.toFixed( 4 ) } ${ h.toFixed( 4 ) }">
  ${ visPath }${ hidPath }
</svg>`;

	// WKWebView ignores <a download> blob saves — use Tauri's native save dialog + write.
	const path = await save( { defaultPath: 'projection.svg', filters: [ { name: 'SVG', extensions: [ 'svg' ] } ] } );
	if ( ! path ) return;
	try {

		await invoke( 'save_svg', { path, content: svg } );
		outputContainer.innerText = `Saved ${ path }`;

	} catch ( e ) {

		outputContainer.innerText = `Save failed: ${ e }`;

	}

}

function render() {

	requestAnimationFrame( render );

	if ( needsRender ) { renderer.render( scene, camera ); needsRender = false; }

	drawThrough.visible = params.displayDrawThroughProjection;
	if ( previewNeedsRender ) { previewRenderer.render( previewScene, previewCamera ); previewNeedsRender = false; }

}
