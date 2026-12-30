import assert from "node:assert/strict";
import {
  REGISTRATION_PHOTO_MAX_BYTES,
  registrationPhotoError,
  registrationPhotoPath,
  registrationPhotoType,
} from "./registration-photo";

const f = (name: string, type: string, size = 1000) => ({ name, type, size });

assert.equal(registrationPhotoType(f("a.JPG", "image/jpeg")), "image/jpeg");
assert.equal(registrationPhotoType(f("a.HEIC", "")), "image/heic");
assert.equal(registrationPhotoType(f("a.heif", "application/octet-stream")), "image/heif");
assert.equal(registrationPhotoType(f("a.avif", "image/avif")), "image/avif");
assert.equal(registrationPhotoType(f("a.pdf", "application/pdf")), null);
assert.equal(registrationPhotoType(f("a.pdf", "")), null);
assert.equal(registrationPhotoType(f("a.svg", "image/svg+xml")), null);
assert.equal(registrationPhotoType(f("a.constructor", "")), null);
assert.equal(registrationPhotoError(f("a.png", "image/png")), null);
assert.ok(registrationPhotoError(f("a.png", "image/png", 0)));
assert.ok(registrationPhotoError(f("a.png", "image/png", REGISTRATION_PHOTO_MAX_BYTES)));
assert.match(registrationPhotoPath("e1", f("My Name.JPEG", "image/jpeg")), /^registration-photos\/e1\/\d+_[0-9a-f]{24}\.jpeg$/);
assert.match(registrationPhotoPath("e1", f("blob", "image/png")), /\.png$/);

console.log("registration-photo tests passed");
