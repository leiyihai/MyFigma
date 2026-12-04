import numpy as np
from PIL import Image
p = r"E:\cutout\fixtures\corpus\原图\Image 331.png"
im = Image.open(p).convert("RGB")
a = np.asarray(im).astype(np.int16)
h,w,_ = a.shape
print("size", w, h, "format", Image.open(p).format)

def stat(name, px):
    px = px.reshape(-1,3)
    lum = px.mean(axis=1)
    print(f"{name:20s} rgb=({px[:,0].mean():5.1f},{px[:,1].mean():5.1f},{px[:,2].mean():5.1f}) lum={lum.mean():5.1f} min={lum.min():5.1f} max={lum.max():5.1f}")

stat("outer 1px ring", np.concatenate([a[0:1].reshape(-1,3), a[-1:].reshape(-1,3), a[:,0:1].reshape(-1,3), a[:,-1:].reshape(-1,3)]))
stat("outer 4px ring", np.concatenate([a[0:4].reshape(-1,3), a[-4:].reshape(-1,3), a[:,0:4].reshape(-1,3), a[:,-4:].reshape(-1,3)]))
stat("TL 64x64", a[:64,:64]); stat("TR 64x64", a[:64,-64:])
stat("BL 64x64", a[-64:,:64]); stat("BR 64x64", a[-64:,-64:])
stat("center 32x32", a[h//2-16:h//2+16, w//2-16:w//2+16])
stat("BR cell", a[int(h*0.80):int(h*0.96), int(w*0.80):int(w*0.96)])

print("near-white(min>240):", round(float((a.min(axis=2)>240).mean()),4))
print("near-white(min>200):", round(float((a.min(axis=2)>200).mean()),4))
print("dark(max<60)       :", round(float((a.max(axis=2)<60).mean()),4))
vals,counts=np.unique(((a.mean(axis=2))//8*8).astype(int),return_counts=True)
top=sorted(zip(counts,vals),reverse=True)[:6]
print("top lum bins:", [(int(v),round(c/a[...,0].size,3)) for c,v in top])
out=r"E:\cutout\research\edge-analysis"
Image.fromarray(a.astype(np.uint8)[:400,:400]).save(out+r"\crop_331_TL.png")
Image.fromarray(a.astype(np.uint8)[h-400:h,w-400:w]).save(out+r"\crop_331_BR.png")
print("crops saved")
