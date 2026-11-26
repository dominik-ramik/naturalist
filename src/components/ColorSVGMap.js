// Colours the regions of an SVG map that is shown in an <object> element.
//
// A region is every element of the SVG that has the region's code as a CSS
// class. The colour is applied through the element's inline style only: the
// element's own `fill` attribute (and anything else the map's author put on
// it) is never overwritten. What the element had before is remembered and put
// back when the map is coloured again, so a region that is no longer coloured
// returns to the look it has in the SVG file instead of the default black.

// element -> text of its `style` attribute before it was coloured (null: it had none)
const originalStyles = new WeakMap();

function colorElement(el, fill) {
  if (!el.style) return; // not a styleable element, nothing to colour

  if (!originalStyles.has(el)) {
    originalStyles.set(el, el.getAttribute("style"));
  }
  el.style.setProperty("fill", fill);
  el.style.setProperty("opacity", "1");
}

function restoreElement(el) {
  if (!originalStyles.has(el)) return; // not coloured by us, leave it as it is

  const original = originalStyles.get(el);
  originalStyles.delete(el);

  if (original === null) {
    el.removeAttribute("style");
  } else {
    el.setAttribute("style", original);
  }
}

export function colorSVGMap(svgObjectElement, regionColors) {
  if (svgObjectElement === undefined || svgObjectElement === null) {
    return;
  }

  const doc = svgObjectElement.contentDocument;
  if (!doc) return;

  //cleanup
  if (svgObjectElement.hasAttribute("data-usedregions")) {
    const prev = svgObjectElement.getAttribute("data-usedregions");
    if (prev) {
      prev.split(" ").forEach(function (suffixlessRegionCode) {
        if (!suffixlessRegionCode) return;
        let regionElements = doc.getElementsByClassName(suffixlessRegionCode);

        for (let elIndex = 0; elIndex < regionElements.length; elIndex++) {
          restoreElement(regionElements[elIndex]);
        }
      });
    }
    svgObjectElement.setAttribute("data-usedregions", "");
  }

  let regions = Object.keys(regionColors);

  if (regions.length > 0) {
    const usedRegionsList = [];

    regions.forEach(function (region) {
      let regionElements = doc.getElementsByClassName(region);

      if (regionElements.length > 0) {
        const fill = regionColors[region];
        for (let elIndex = 0; elIndex < regionElements.length; elIndex++) {
          colorElement(regionElements[elIndex], fill);
        }

        usedRegionsList.push(region);
      }
    });

    svgObjectElement.setAttribute("data-usedregions", usedRegionsList.join(" "));
  }
}