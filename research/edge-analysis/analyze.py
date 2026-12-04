import sys, os, json
import numpy as np
from PIL import Image

root = r"C:\Users\Administrator\Desktop\测试用例图"
out  = r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\evidence"
names = ["Image 122 (2).png", "内部有白色填充.png", "不想要描边、需要往里切掉黑边的.png", "Image 331.png"]

def band_stats(rgba):
    a = rgba[...,3]
    op = a > 127
    bg = a == 0
    # boundary: opaque pixel with a 4-neighbour that is fully transparent
    nb = np.zeros_like(bg)
    nb[1:,:] |= bg[:-1,:]; nb[:-1,:] |= bg[1:,:]
    nb[:,1:] |= bg[:,:-1]; nb[:,:-1] |= bg[:,1:]
    edge = op & nb
    n = int(edge.sum())
    if n == 0: return dict(edge_px=0)
    px = rgba[...,:3][edge].astype(np.float32)
    lum = px.mean(axis=1)
    bright = (px.min(axis=1) > 230).mean()
    return dict(edge_px=n, edge_lum_mean=round(float(lum.mean()),1),
                edge_lum_p95=round(float(np.percentile(lum,95)),1),
                bright_opaque_frac=round(float(bright),3),
                soft_frac=round(float(((a>0)&(a<255)).sum())/a.size,4),
                trans_frac=round(float((a==0).mean()),3))

def src_bg(path):
    im = Image.open(path).convert("RGB")
    arr = np.asarray(im).astype(np.float32)
    h,w,_ = arr.shape
    b = max(2,int(min(h,w)*0.03))
    strips = np.concatenate([arr[:b,:,:].reshape(-1,3), arr[-b:,:,:].reshape(-1,3),
                             arr[:,:b,:].reshape(-1,3), arr[:,-b:,:].reshape(-1,3)])
    lum = strips.mean(axis=1)
    return dict(size=f"{w}x{h}", border_lum_mean=round(float(lum.mean()),1),
                border_lum_min=round(float(lum.min()),1), border_lum_max=round(float(lum.max()),1),
                border_std=round(float(lum.std()),1),
                nonwhite_frac=round(float((lum<250).mean()),4))

rep = []
for nm in names:
    e = {}
    for sub in ["原图","正常图","有白边翻车的"]:
        p = os.path.join(root, sub, nm)
        if not os.path.exists(p): continue
        if sub == "原图":
            e[sub] = src_bg(p)
        else:
            im = Image.open(p).convert("RGBA")
            e[sub] = band_stats(np.asarray(im))
            # composite on magenta, downscale for viewing
            arr = np.asarray(im).astype(np.float32)
            al = arr[...,3:4]/255.0
            comp = (arr[...,:3]*al + np.array([255,0,255],dtype=np.float32)*(1-al)).astype(np.uint8)
            small = Image.fromarray(comp).resize((512,int(512*comp.shape[0]/comp.shape[1])), Image.LANCZOS)
            tag = "good" if sub=="正常图" else "fringe"
            small.save(os.path.join(out, f"{tag}_{nm.replace(' ','_').replace('、','_') }"))
    rep.append({"file":nm, "stats":e})

print(json.dumps(rep, ensure_ascii=False, indent=1))
