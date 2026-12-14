# webxr-apartment-demo

A WebXR demo for Chrome on Android: an apartment community site where you pin floor plans to a real surface and view them in AR at true scale.

## Floor plans

`floorplans/*.json` describes each unit in meters: rooms, walls, door and window openings, and furniture boxes. The origin is the entry-side corner, x runs along the front wall, and z runs toward the window wall. Fixtures render as furniture chosen by name (bed, sofa, counter, and so on) and back onto the wall they touch; an optional `"back": "-x" | "+x" | "-z" | "+z"` overrides that.

- The Alder: studio, 46.8 m² (about 504 sq ft)
- The Birch: 1 bedroom, 65.5 m² (about 705 sq ft)

## Run it

- Local: run `npx serve . -l 8080`, then `adb reverse tcp:8080 tcp:8080`, and open http://localhost:8080 in Chrome on the phone.
- Deploy: in the repo's Pages settings, deploy from the `main` branch at the repo root; WebXR needs the HTTPS URL it gives you.
- Tests: `node --test` (no dependencies).
