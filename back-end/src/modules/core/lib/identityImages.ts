export type IdentityImages = { front: string; back: string; selfie?: string }

type ParseResult = { ok: true; images: IdentityImages } | { ok: false }

const IMAGE_DATA_URL = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/
const MAX_DATA_URL_LENGTH = 15_000_000

function validImage(value: unknown) {
  const image = String(value || '')
  return IMAGE_DATA_URL.test(image) && image.length <= MAX_DATA_URL_LENGTH ? image : ''
}

/**
 * Ảnh xác minh khi KOC đăng ký: bắt buộc hai mặt CCCD, ảnh chân dung (cầm CCCD) là tùy chọn.
 * Nếu có gửi ảnh chân dung thì vẫn phải đúng định dạng và dung lượng.
 */
export function parseIdentityImages(files: Record<string, unknown> | undefined | null): ParseResult {
  const front = validImage(files?.frontPreview)
  const back = validImage(files?.backPreview)
  if (!front || !back) return { ok: false }
  const rawSelfie = files?.selfiePreview
  if (!rawSelfie) return { ok: true, images: { front, back } }
  const selfie = validImage(rawSelfie)
  if (!selfie) return { ok: false }
  return { ok: true, images: { front, back, selfie } }
}
