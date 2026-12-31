import assert from 'node:assert/strict'
import test from 'node:test'
import { parseIdentityImages } from './identityImages.js'
import { uploadKocIdentityImages } from './s3Identity.js'

// Ảnh giả, không phải dữ liệu thật.
const FAKE_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w=='
const FAKE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'

test('chấp nhận đăng ký chỉ với ảnh hai mặt CCCD, ảnh chân dung là tùy chọn', () => {
  const result = parseIdentityImages({ frontPreview: FAKE_JPEG, backPreview: FAKE_PNG })
  assert.deepEqual(result, { ok: true, images: { front: FAKE_JPEG, back: FAKE_PNG } })
  const blankSelfie = parseIdentityImages({ frontPreview: FAKE_JPEG, backPreview: FAKE_PNG, selfiePreview: '' })
  assert.deepEqual(blankSelfie, { ok: true, images: { front: FAKE_JPEG, back: FAKE_PNG } })
})

test('giữ ảnh chân dung khi KOC có tải lên', () => {
  const result = parseIdentityImages({ frontPreview: FAKE_JPEG, backPreview: FAKE_JPEG, selfiePreview: FAKE_PNG })
  assert.deepEqual(result, { ok: true, images: { front: FAKE_JPEG, back: FAKE_JPEG, selfie: FAKE_PNG } })
})

test('từ chối ảnh chân dung sai định dạng thay vì lặng lẽ bỏ qua', () => {
  assert.equal(parseIdentityImages({ frontPreview: FAKE_JPEG, backPreview: FAKE_JPEG, selfiePreview: 'data:image/gif;base64,R0lG' }).ok, false)
})

test('từ chối khi thiếu ảnh CCCD mặt trước hoặc mặt sau', () => {
  assert.equal(parseIdentityImages({ backPreview: FAKE_JPEG, selfiePreview: FAKE_JPEG }).ok, false)
  assert.equal(parseIdentityImages({ frontPreview: FAKE_JPEG, selfiePreview: FAKE_JPEG }).ok, false)
  assert.equal(parseIdentityImages({}).ok, false)
  assert.equal(parseIdentityImages(undefined).ok, false)
})

test('từ chối ảnh CCCD sai định dạng hoặc quá dung lượng', () => {
  assert.equal(parseIdentityImages({ frontPreview: 'data:image/gif;base64,R0lG', backPreview: FAKE_JPEG }).ok, false)
  assert.equal(parseIdentityImages({ frontPreview: 'https://example.com/a.jpg', backPreview: FAKE_JPEG }).ok, false)
  const tooLarge = 'data:image/jpeg;base64,' + 'A'.repeat(15_000_001)
  assert.equal(parseIdentityImages({ frontPreview: tooLarge, backPreview: FAKE_JPEG }).ok, false)
})

async function devUpload(images: Parameters<typeof uploadKocIdentityImages>[2]) {
  const warn = console.warn
  console.warn = () => {}
  try {
    // Không có cấu hình S3 → dùng dev fallback, không gọi S3 thật.
    return await uploadKocIdentityImages({ NODE_ENV: 'development' }, 'koc-test', images)
  } finally {
    console.warn = warn
  }
}

test('chỉ tạo key lưu trữ cho ảnh có thật khi không có ảnh chân dung', async () => {
  assert.deepEqual(await devUpload({ front: FAKE_JPEG, back: FAKE_JPEG }), {
    front: 'local/identity/koc-test/front.jpg',
    back: 'local/identity/koc-test/back.jpg',
    selfie: '',
  })
})

test('tạo key lưu trữ cho ảnh chân dung khi có', async () => {
  assert.deepEqual(await devUpload({ front: FAKE_JPEG, back: FAKE_JPEG, selfie: FAKE_JPEG }), {
    front: 'local/identity/koc-test/front.jpg',
    back: 'local/identity/koc-test/back.jpg',
    selfie: 'local/identity/koc-test/selfie.jpg',
  })
})
