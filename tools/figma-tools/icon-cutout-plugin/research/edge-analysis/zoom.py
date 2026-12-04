import numpy as np
from PIL import Image
root = r"C:\Users\Administrator\Desktop\测试用例图"
out  = r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\evidence"

def load(sub, nm):
    return Image.open(root + "\\" + sub + "\\" + nm).convert("RGBA")

def zoom_pair(nm, box, scale, tag):
    a = load("正常图", nm).crop(box)
    b = load("有白边翻车的", nm).crop(box)
    w,h = a.size
    canvas = Image.new("RGBA", (w*2*scale + 12*scale, h*scale), (255,0,255,255))
    def onmag(im):
        arr = np.asarray(im).astype(np.float32); al = arr[...,3:4]/255.0
        c = (arr[...,:3]*al + np.array([255,0,255],np.float32)*(1-al)).astype(np.uint8)
        return Image.fromarray(c).resize((w*scale,h*scale), Image.NEAREST)
    canvas.paste(onmag(a),(0,0)); canvas.paste(onmag(b),(w*scale+12*scale,0))
    canvas.convert("RGB").save(out + "\\zoom_"+tag+".png")
    print("saved zoom_"+tag+".png", canvas.size)

zoom_pair("内部有白色填充.png", (150,120,350,320), 4, "whitefill")

# does the subject touch the frame in these cutouts?
for nm in ["Image 331.png","Image 122 (2).png","内部有白色填充.png","不想要描边、需要往里切掉黑边的.png"]:
    a = np.asarray(load("正常图", nm))[...,3]
    h,w = a.shape
    edges = {"top":int((a[0,:]>127).sum()),"bottom":int((a[-1,:]>127).sum()),
             "left":int((a[:,0]>127).sum()),"right":int((a[:,-1]>127).sum())}
    print(nm, "opaque px on frame edges:", edges)
