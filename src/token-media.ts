/**
 * Form block for the token image: pick from the device, preview, then an explicit "Upload to
 * Walrus" step. Uploads are public, so nothing leaves the browser until the person clicks.
 */
import { h, errorText } from "./dom";
import {
  checkImage,
  DESCRIPTION_MAX,
  STORAGE_EPOCHS,
  uploadTokenMetadata,
  type ImageType,
  type StoredBlob,
} from "./metadata";

export interface TokenMedia {
  readonly element: HTMLElement;
  /** The metadata URI to launch with, "" when no image was chosen, or an error to show. */
  metadataURI(): { ok: true; uri: string } | { ok: false; error: string };
}

export function mountTokenMedia(fields: { name: HTMLInputElement; symbol: HTMLInputElement }, onChange: () => void): TokenMedia {
  const fileInput = h("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp", "aria-describedby": "img-hint" });
  const description = h("textarea", { rows: "2", maxlength: String(DESCRIPTION_MAX), placeholder: "One or two lines about the token (optional)" });
  const preview = h("img", { class: "thumb", alt: "", hidden: true });
  const uploadButton = h("button", { type: "button", disabled: true }, "Upload to Walrus");
  const removeButton = h("button", { type: "button", hidden: true }, "Remove image");
  const status = h("p", { class: "status", role: "status" }, "");

  let image: { bytes: Uint8Array; type: ImageType } | undefined;
  let storedImage: StoredBlob | undefined;
  let uploaded: { uri: string; key: string; imageURL: string } | undefined;
  let previewUrl: string | undefined;
  let busy = false;

  const textKey = (): string => JSON.stringify([fields.name.value.trim(), fields.symbol.value.trim(), description.value.trim()]);

  const refresh = (): void => {
    const stale = uploaded !== undefined && uploaded.key !== textKey();
    uploadButton.disabled = busy || !image || (uploaded !== undefined && !stale);
    uploadButton.textContent = stale ? "Upload again" : "Upload to Walrus";
    removeButton.hidden = !image;
    removeButton.disabled = busy;
    if (stale && !busy) status.textContent = "Name, symbol or description changed after the upload. Upload again so the metadata matches.";
  };

  const clear = (): void => {
    image = undefined;
    storedImage = undefined;
    uploaded = undefined;
    status.textContent = "";
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = undefined;
    preview.removeAttribute("src");
    preview.hidden = true;
  };

  removeButton.addEventListener("click", () => {
    if (busy) return;
    clear();
    fileInput.value = "";
    refresh();
    onChange();
  });

  fileInput.addEventListener("change", async () => {
    clear();
    const file = fileInput.files?.[0];
    if (file) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const check = checkImage(bytes);
      if (check.ok) {
        image = { bytes, type: check.type };
        previewUrl = URL.createObjectURL(new Blob([bytes], { type: check.type }));
        preview.src = previewUrl;
        preview.hidden = false;
      } else {
        status.textContent = check.error;
        fileInput.value = "";
      }
    }
    refresh();
    onChange();
  });

  for (const input of [fields.name, fields.symbol, description]) {
    input.addEventListener("input", refresh);
  }

  uploadButton.addEventListener("click", async () => {
    if (!image || busy) return;
    const name = fields.name.value.trim();
    const symbol = fields.symbol.value.trim();
    if (!name || !symbol) {
      status.textContent = "Fill in the name and symbol first; they go into the metadata.";
      return;
    }
    busy = true;
    refresh();
    try {
      const key = textKey();
      const result = await uploadTokenMetadata(
        image,
        { name, symbol, description: description.value },
        (step) => (status.textContent = step === "image" ? "Uploading the image to Walrus…" : "Uploading the metadata to Walrus…"),
        fetch,
        storedImage,
      );
      storedImage = result.image;
      uploaded = { uri: result.metadataURI, key, imageURL: result.imageURL };
      status.replaceChildren(
        "Stored on Walrus Testnet: ",
        h("a", { href: result.imageURL, rel: "noopener noreferrer", target: "_blank" }, "image"),
        " · ",
        h("a", { href: result.metadataURI, rel: "noopener noreferrer", target: "_blank" }, "metadata"),
      );
    } catch (error) {
      status.textContent = errorText(error);
    } finally {
      busy = false;
      refresh();
      onChange();
    }
  });

  const element = h(
    "div",
    { class: "media full" },
    h(
      "label",
      {},
      "Token image",
      h("span", { class: "mediarow" }, preview, fileInput),
      h(
        "span",
        { class: "hint", id: "img-hint" },
        `PNG, JPEG, GIF or WebP, up to 1 MB. Uploads are public and stored on Walrus Testnet for ${STORAGE_EPOCHS} days; the testnet can reset.`,
      ),
    ),
    h("label", {}, "Description", description),
    h("div", { class: "actions" }, uploadButton, removeButton),
    status,
  );

  return {
    element,
    metadataURI() {
      if (!image) return { ok: true, uri: "" };
      if (!uploaded) return { ok: false, error: "Upload the image to Walrus before previewing, or remove it." };
      if (uploaded.key !== textKey()) return { ok: false, error: "The metadata is out of date. Upload again so it matches the name, symbol and description." };
      return { ok: true, uri: uploaded.uri };
    },
  };
}
