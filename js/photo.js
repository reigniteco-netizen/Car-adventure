// Makes a photo small enough to send. Redrawing it also removes hidden data such as where it was taken.
// Used by the booking form and the dashboard. Returns a JPEG as a data: address.
async function shrinkPhoto(file) {
  let pic;
  try { pic = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw new Error("That file can't be opened as a photo. Choose a JPG or PNG picture."); }
  const scale = Math.min(1, 1800 / Math.max(pic.width, pic.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(pic.width * scale), height: Math.round(pic.height * scale) });
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(pic, 0, 0, canvas.width, canvas.height);
  pic.close();
  return canvas.toDataURL('image/jpeg', 0.85);
}
