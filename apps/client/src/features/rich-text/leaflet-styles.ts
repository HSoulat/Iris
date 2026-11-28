/**
 * The few Leaflet rules the location map of the map dialog needs (feature 011, FR-034, R16),
 * injected as a <style> element when the map is first opened. Metro cannot load
 * `leaflet/dist/leaflet.css` on demand (a CSS import is bundled eagerly into the page), and a
 * static import would ship Leaflet's styles to every visitor. The pin is a CSS-only
 * `L.divIcon`, so none of the library's image rules are needed. `style-src` already allows
 * inline styles.
 */
const STYLE_ID = 'iris-leaflet-styles';

const CSS = `
.leaflet-pane,.leaflet-tile,.leaflet-marker-icon,.leaflet-tile-container,.leaflet-zoom-box,
.leaflet-map-pane svg,.leaflet-map-pane canvas{position:absolute;left:0;top:0}
.leaflet-container{overflow:hidden;position:relative;-webkit-tap-highlight-color:transparent;
outline-offset:1px;font-family:inherit;font-size:12px;background:gainsboro}
.leaflet-tile,.leaflet-marker-icon{user-select:none;-webkit-user-drag:none}
.leaflet-tile::selection{background:transparent}
.leaflet-container .leaflet-tile{max-width:none!important;max-height:none!important}
.leaflet-tile{visibility:hidden}
.leaflet-tile-loaded{visibility:inherit}
.leaflet-pane{z-index:400}
.leaflet-tile-pane{z-index:200}
.leaflet-overlay-pane{z-index:400}
.leaflet-shadow-pane{z-index:500}
.leaflet-marker-pane{z-index:600}
.leaflet-tooltip-pane{z-index:650}
.leaflet-popup-pane{z-index:700}
.leaflet-map-pane canvas{z-index:100}
.leaflet-map-pane svg{z-index:200}
.leaflet-zoom-animated{transform-origin:0 0}
.leaflet-zoom-anim .leaflet-zoom-animated{transition:transform .25s cubic-bezier(0,0,.25,1)}
.leaflet-zoom-anim .leaflet-tile,.leaflet-pan-anim .leaflet-tile{transition:none}
.leaflet-zoom-anim .leaflet-zoom-hide{visibility:hidden}
.leaflet-interactive{cursor:pointer}
.leaflet-grab{cursor:grab}
.leaflet-dragging .leaflet-grab,.leaflet-dragging .leaflet-grab .leaflet-interactive,
.leaflet-dragging .leaflet-marker-draggable{cursor:move;cursor:grabbing}
.leaflet-marker-icon,.leaflet-marker-shadow{display:block}
.leaflet-container .leaflet-marker-pane img{max-width:none!important;max-height:none!important}
.leaflet-top,.leaflet-bottom{position:absolute;z-index:1000;pointer-events:none}
.leaflet-top{top:0}.leaflet-right{right:0}.leaflet-bottom{bottom:0}.leaflet-left{left:0}
.leaflet-control{position:relative;z-index:800;pointer-events:visiblePainted;pointer-events:auto;
float:left;clear:both}
.leaflet-right .leaflet-control{float:right}
.leaflet-bottom .leaflet-control{margin-bottom:10px}
.leaflet-left .leaflet-control{margin-left:10px}
.leaflet-right .leaflet-control{margin-right:10px}
.leaflet-control-zoom a{display:block;width:44px;height:44px;line-height:44px;text-align:center;
text-decoration:none;font:bold 20px 'Lucida Console',Monaco,monospace;color:black;background:white;
border-bottom:1px solid silver}
.leaflet-control-zoom{border:2px solid gray;border-radius:4px;overflow:hidden}
.leaflet-control-zoom a.leaflet-disabled{cursor:default;color:darkgray;background:whitesmoke}
.leaflet-control-attribution{background:white;padding:0 5px;color:dimgray;margin:0}
.leaflet-control-attribution a{color:steelblue;text-decoration:none}
.leaflet-control-attribution a:hover,.leaflet-control-attribution a:focus{text-decoration:underline}
.iris-map-pin{background:transparent;border:0}
.iris-map-pin span{display:block;width:22px;height:22px;border-radius:50% 50% 50% 0;
background:var(--color-primary,seagreen);border:2px solid white;box-shadow:0 1px 4px gray;
transform:rotate(-45deg)}
`;

/** Adds the stylesheet once; safe to call on every open. */
export function ensureLeafletStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}
