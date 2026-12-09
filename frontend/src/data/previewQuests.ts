import type { IconName } from "../components/Icon";
import type { LatLngTuple } from "leaflet";

export const previewCategories = ["Delivery", "Moving", "Tech", "Academic"] as const;
export type PreviewCategory = typeof previewCategories[number];

export const previewCategoryIcons: Record<PreviewCategory, IconName> = {
  Delivery: "bike",
  Moving: "box",
  Tech: "bolt",
  Academic: "book",
};

export type PreviewQuest = {
  id: string;
  category: PreviewCategory;
  title: string;
  location: string;
  reward: number;
  point: LatLngTuple;
  description: string;
};

// Fictional examples at public landmarks. The public page never fetches quest data.
export const previewQuests: PreviewQuest[] = [
  {
    id: "lunch",
    category: "Delivery",
    title: "Grab lunch from the Student Center",
    location: "Stratton Student Center",
    reward: 8,
    point: [42.35902, -71.09472],
    description: "Pick up a prepaid lunch order and meet outside Lobby 7 for the handoff.",
  },
  {
    id: "boxes",
    category: "Moving",
    title: "Carry two boxes across campus",
    location: "Killian Court",
    reward: 15,
    point: [42.35862, -71.09178],
    description: "Meet at Killian Court and help carry two boxes of club supplies to the Student Center.",
  },
  {
    id: "projector",
    category: "Tech",
    title: "Help set up a projector",
    location: "Stata Center",
    reward: 12,
    point: [42.36187, -71.09010],
    description: "Help connect a laptop to a projector and check the sound before a club meeting.",
  },
  {
    id: "practice",
    category: "Academic",
    title: "Practice a presentation with me",
    location: "MIT Media Lab",
    reward: 10,
    point: [42.36038, -71.08718],
    description: "Listen to a short presentation run-through and give feedback on pacing and clarity.",
  },
];
