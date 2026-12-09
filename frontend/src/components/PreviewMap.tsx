import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import Icon from "./Icon";
import { previewQuests, type PreviewQuest } from "../data/previewQuests";
import { MAP_TILE_OPTIONS, MAP_TILE_URL } from "../data/requests";

const campusBounds = L.latLngBounds(previewQuests.map(quest => quest.point)).pad(0.18);

function centerOnCampus(map: L.Map) {
  map.fitBounds(campusBounds, { padding: [28, 74], maxZoom: 16.5, animate: false });
}

type Props = {
  quests: PreviewQuest[];
  selected: PreviewQuest;
  onSelect: (quest: PreviewQuest) => void;
  onViewDetails: () => void;
};

export default function PreviewMap({ quests, selected, onSelect, onViewDetails }: Props) {
  const canvas = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const markers = useRef(new Map<string, L.Marker>());
  const [tilesUnavailable, setTilesUnavailable] = useState(false);

  useEffect(() => {
    if (!canvas.current) return;
    const instance = L.map(canvas.current, {
      zoomControl: false,
      scrollWheelZoom: false,
      minZoom: 13,
      maxZoom: 18,
      zoomSnap: 0.5,
      maxBounds: campusBounds.pad(2),
    });
    map.current = instance;
    instance.attributionControl.setPrefix(false);

    let hasTiles = false;
    const tiles = L.tileLayer(MAP_TILE_URL, MAP_TILE_OPTIONS);
    tiles.on("tileload", () => {
      if (hasTiles) return;
      hasTiles = true;
      setTilesUnavailable(false);
    });
    tiles.on("load", () => { if (!hasTiles) setTilesUnavailable(true); });
    tiles.addTo(instance);
    centerOnCampus(instance);

    let compact = instance.getSize().x < 500;
    const observer = new ResizeObserver(() => {
      instance.invalidateSize({ pan: false });
      const nextCompact = instance.getSize().x < 500;
      if (compact !== nextCompact) centerOnCampus(instance);
      compact = nextCompact;
    });
    observer.observe(canvas.current);
    return () => {
      observer.disconnect();
      instance.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    const markerIndex = markers.current;
    const layer = L.layerGroup().addTo(instance);
    for (const quest of quests) {
      const label = `View example: ${quest.title}, $${quest.reward}`;
      const marker = L.marker(quest.point, {
        icon: L.divIcon({
          className: "preview-pin",
          html: `<span>$${quest.reward}</span>`,
          iconSize: [46, 44],
          iconAnchor: [23, 43],
        }),
        title: label,
        riseOnHover: true,
      }).addTo(layer);
      marker.on("click", () => onSelect(quest));
      const control = marker.getElement();
      control?.setAttribute("aria-label", label);
      control?.addEventListener("keydown", event => {
        if (event.key !== " ") return;
        event.preventDefault();
        onSelect(quest);
      });
      markerIndex.set(quest.id, marker);
    }
    return () => {
      layer.remove();
      markerIndex.clear();
    };
  }, [quests, onSelect]);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    markers.current.forEach((marker, id) => {
      const active = id === selected.id;
      marker.setZIndexOffset(active ? 500 : 0);
      const control = marker.getElement();
      control?.classList.toggle("is-selected", active);
      control?.setAttribute("aria-pressed", String(active));
    });
    if (!instance.getBounds().pad(-0.1).contains(selected.point)) {
      instance.panTo(selected.point, { animate: false });
    }
  }, [selected, quests, onSelect]);

  return (
    <div className="preview-map">
      <div className="preview-map-canvas" ref={canvas} aria-label="Interactive MIT campus map" role="region" />
      <div className="preview-map-label"><Icon name="location" size={17} /> MIT campus</div>
      <div className="preview-map-tools" role="group" aria-label="Map controls">
        <div className="preview-map-zoom">
          <button type="button" aria-label="Zoom in" onClick={() => map.current?.zoomIn()}><Icon name="plus" size={20} /></button>
          <button type="button" aria-label="Zoom out" onClick={() => map.current?.zoomOut()}><Icon name="minus" size={20} /></button>
        </div>
        <button type="button" aria-label="Reset map to campus" onClick={() => { if (map.current) centerOnCampus(map.current); }}><Icon name="location" size={19} /></button>
      </div>
      {tilesUnavailable && <p className="preview-map-fallback" role="status">Map imagery unavailable. You can still browse example quests.</p>}
      <button className="preview-map-selection" type="button" onClick={onViewDetails} aria-label={`View details: ${selected.title}`}>
        <span>{selected.title}</span><Icon name="chevron" size={17} />
      </button>
    </div>
  );
}
