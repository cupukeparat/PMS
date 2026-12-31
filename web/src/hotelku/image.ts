/**
 * Perkecil di peramban sampai muat di batas server: unggahan ringan, disk hemat, dan lokasi di dalam berkas foto ikut terbuang.
 * WebP lebih kecil; peramban yang tidak bisa membuatnya memakai JPEG.
 */
export async function shrink(file: File, side: number, limit: number): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error(`${file.name} tidak bisa dibaca. Pakai foto JPEG, PNG, atau WebP.`); });
  const canvas = document.createElement('canvas'), c = canvas.getContext('2d')!;
  try {
    for (let size = side; size >= side / 4; size *= 0.8) {
      const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height); c.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.8, 0.65]) {
        const webp = canvas.toDataURL('image/webp', quality), url = webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', quality);
        const data = url.split(',')[1]!;
        if (data.length * 0.75 <= limit) return data;
      }
    }
  } finally { bitmap.close(); }
  throw new Error(`${file.name} terlalu besar. Coba foto lain.`);
}
