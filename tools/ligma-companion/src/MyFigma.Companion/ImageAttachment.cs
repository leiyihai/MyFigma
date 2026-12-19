using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace MyFigma.Companion;

public sealed class ImageAttachment
{
    private static readonly byte[] PngSignature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

    public string Name { get; }
    public byte[] PngBytes { get; }
    public int PixelWidth { get; }
    public int PixelHeight { get; }
    public BitmapSource Preview { get; }
    public string Base64 => Convert.ToBase64String(PngBytes);
    public string SizeLabel => $"{PixelWidth} × {PixelHeight}";

    private ImageAttachment(string name, byte[] pngBytes, BitmapSource preview, int width, int height)
    {
        Name = name;
        PngBytes = pngBytes;
        Preview = preview;
        PixelWidth = width;
        PixelHeight = height;
    }

    public static bool HasPngSignature(ReadOnlySpan<byte> bytes)
        => bytes.Length >= 8 && bytes[..8].SequenceEqual(PngSignature);

    public static ImageAttachment FromPng(byte[] bytes, string? name = null)
    {
        if (!HasPngSignature(bytes))
        {
            throw new InvalidDataException("剪贴板内容不是有效的 PNG。");
        }
        var frame = DecodeFrame(bytes);
        return new ImageAttachment(name ?? "参考图", bytes, frame, frame.PixelWidth, frame.PixelHeight);
    }

    public static ImageAttachment FromImageBytes(byte[] bytes, string? mimeType, string? name = null)
    {
        if (bytes.Length == 0)
        {
            throw new InvalidDataException("图片为空。");
        }
        if (HasPngSignature(bytes) || string.Equals(mimeType, "image/png", StringComparison.OrdinalIgnoreCase))
        {
            if (!HasPngSignature(bytes))
            {
                throw new InvalidDataException("收到的 PNG 附件无效。");
            }
            return FromPng(bytes, name);
        }

        var frame = DecodeFrame(bytes);
        using var stream = new MemoryStream();
        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(frame));
        encoder.Save(stream);
        var png = stream.ToArray();
        return FromPng(png, name ?? "生成结果");
    }

    private static BitmapFrame DecodeFrame(byte[] bytes)
    {
        try
        {
            using var stream = new MemoryStream(bytes, writable: false);
            var decoder = BitmapDecoder.Create(stream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
            if (decoder.Frames.Count == 0)
            {
                throw new InvalidDataException("图片没有可用帧。");
            }
            var frame = BitmapFrame.Create(decoder.Frames[0]);
            frame.Freeze();
            return frame;
        }
        catch (NotSupportedException ex)
        {
            throw new InvalidDataException("无法识别图片格式。", ex);
        }
        catch (FormatException ex)
        {
            throw new InvalidDataException("图片数据已损坏。", ex);
        }
    }
}

public static class SystemClipboard
{
    public static ImageAttachment? ReadPng()
    {
        try
        {
            var data = Clipboard.GetDataObject();
            if (data is null)
            {
                return null;
            }

            if (data.GetDataPresent("PNG"))
            {
                var raw = data.GetData("PNG");
                var bytes = raw switch
                {
                    MemoryStream ms => ms.ToArray(),
                    byte[] buffer => buffer,
                    _ => null,
                };
                if (bytes is not null && ImageAttachment.HasPngSignature(bytes))
                {
                    try
                    {
                        return ImageAttachment.FromPng(bytes);
                    }
                    catch (InvalidDataException)
                    {
                        // Fall through to the bitmap representation.
                    }
                }
            }

            if (Clipboard.ContainsImage())
            {
                var image = Clipboard.GetImage();
                if (image is not null)
                {
                    using var stream = new MemoryStream();
                    var encoder = new PngBitmapEncoder();
                    encoder.Frames.Add(BitmapFrame.Create(image));
                    encoder.Save(stream);
                    return ImageAttachment.FromPng(stream.ToArray());
                }
            }
        }
        catch (System.Runtime.InteropServices.COMException)
        {
            // Clipboard can be briefly locked by another process; treat as no image.
        }
        return null;
    }

    public static void WritePng(ImageAttachment image)
    {
        var data = new DataObject();
        data.SetData("PNG", new MemoryStream(image.PngBytes, writable: false));
        data.SetImage(image.Preview);
        Clipboard.SetDataObject(data, true);
    }
}
