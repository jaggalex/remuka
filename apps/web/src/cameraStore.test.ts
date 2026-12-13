import { expect, it } from "vitest";
import { cameraStore } from "./cameraStore";

it("keeps a personal tour out of awareness through exploration, reconnect and exit", () => {
  const previous = cameraStore.get();
  const room = {x: 10, y: 5, zoom: 1};
  const visited = {x: 1600, y: 2200, zoom: 2};
  const events: string[] = [];
  cameraStore.set(room);
  const unsubscribe = cameraStore.subscribe(source => events.push(source));
  try {
    const leave = cameraStore.beginTour();
    try {
      cameraStore.set(visited);
      expect(cameraStore.get()).toEqual(visited);
      expect(cameraStore.shared()).toEqual(room);
      cameraStore.update(camera => ({...camera, x: 1200}));
      cameraStore.set(previous, "follow");
      cameraStore.set(previous, "fit");
      expect(cameraStore.get()).toEqual({...visited, x: 1200});
      expect(cameraStore.shared()).toEqual(room);
    } finally {
      leave();
    }
    expect(cameraStore.get()).toEqual(room);
    expect(cameraStore.shared()).toEqual(room);
    expect(events).toEqual(["tour", "tour", "tour", "tour"]);
    cameraStore.set(visited, "follow");
    expect(events.at(-1)).toBe("follow");
    expect(cameraStore.shared()).toEqual(visited);
  } finally {
    unsubscribe();
    cameraStore.set(previous);
  }
});
