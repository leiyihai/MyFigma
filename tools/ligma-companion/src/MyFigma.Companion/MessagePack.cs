using System.Buffers.Binary;
using System.Collections;
using System.Text;

namespace MyFigma.Companion;

/// <summary>Small MessagePack codec for Figwright's local /rpc envelope; no extension types are needed.</summary>
public static class MessagePackCodec
{
    public static byte[] Encode(object? value)
    {
        using var stream = new MemoryStream();
        Write(stream, value);
        return stream.ToArray();
    }

    public static object? Decode(ReadOnlySpan<byte> data)
    {
        var reader = new Reader(data);
        var value = reader.ReadValue();
        return value;
    }

    private static void Write(Stream stream, object? value)
    {
        switch (value)
        {
            case null:
                stream.WriteByte(0xC0);
                break;
            case bool b:
                stream.WriteByte(b ? (byte)0xC3 : (byte)0xC2);
                break;
            case byte or sbyte or short or ushort or int or uint or long or ulong:
                WriteInteger(stream, Convert.ToInt64(value));
                break;
            case float f:
                stream.WriteByte(0xCA);
                Span<byte> fbuf = stackalloc byte[4];
                BinaryPrimitives.WriteSingleBigEndian(fbuf, f);
                stream.Write(fbuf);
                break;
            case double d:
                stream.WriteByte(0xCB);
                Span<byte> dbuf = stackalloc byte[8];
                BinaryPrimitives.WriteDoubleBigEndian(dbuf, d);
                stream.Write(dbuf);
                break;
            case string s:
                WriteString(stream, s);
                break;
            case byte[] bytes:
                WriteBinary(stream, bytes);
                break;
            case IDictionary<string, object?> map:
                WriteMapHeader(stream, map.Count);
                foreach (var pair in map)
                {
                    WriteString(stream, pair.Key);
                    Write(stream, pair.Value);
                }
                break;
            case IDictionary dictionary:
                WriteMapHeader(stream, dictionary.Count);
                foreach (DictionaryEntry entry in dictionary)
                {
                    Write(stream, entry.Key?.ToString() ?? string.Empty);
                    Write(stream, entry.Value);
                }
                break;
            case IEnumerable enumerable:
                var items = enumerable.Cast<object?>().ToList();
                WriteArrayHeader(stream, items.Count);
                foreach (var item in items)
                {
                    Write(stream, item);
                }
                break;
            default:
                WriteString(stream, value.ToString() ?? string.Empty);
                break;
        }
    }

    private static void WriteMapHeader(Stream stream, int count)
    {
        if (count < 16) stream.WriteByte((byte)(0x80 | count));
        else if (count <= 0xFFFF)
        {
            stream.WriteByte(0xDE);
            Span<byte> buf = stackalloc byte[2];
            BinaryPrimitives.WriteUInt16BigEndian(buf, (ushort)count);
            stream.Write(buf);
        }
        else
        {
            stream.WriteByte(0xDF);
            Span<byte> buf = stackalloc byte[4];
            BinaryPrimitives.WriteUInt32BigEndian(buf, (uint)count);
            stream.Write(buf);
        }
    }

    private static void WriteArrayHeader(Stream stream, int count)
    {
        if (count < 16) stream.WriteByte((byte)(0x90 | count));
        else if (count <= 0xFFFF)
        {
            stream.WriteByte(0xDC);
            Span<byte> buf = stackalloc byte[2];
            BinaryPrimitives.WriteUInt16BigEndian(buf, (ushort)count);
            stream.Write(buf);
        }
        else
        {
            stream.WriteByte(0xDD);
            Span<byte> buf = stackalloc byte[4];
            BinaryPrimitives.WriteUInt32BigEndian(buf, (uint)count);
            stream.Write(buf);
        }
    }

    private static void WriteString(Stream stream, string value)
    {
        var bytes = Encoding.UTF8.GetBytes(value);
        if (bytes.Length < 32) stream.WriteByte((byte)(0xA0 | bytes.Length));
        else if (bytes.Length <= 0xFF)
        {
            stream.WriteByte(0xD9);
            stream.WriteByte((byte)bytes.Length);
        }
        else if (bytes.Length <= 0xFFFF)
        {
            stream.WriteByte(0xDA);
            Span<byte> buf = stackalloc byte[2];
            BinaryPrimitives.WriteUInt16BigEndian(buf, (ushort)bytes.Length);
            stream.Write(buf);
        }
        else
        {
            stream.WriteByte(0xDB);
            Span<byte> buf = stackalloc byte[4];
            BinaryPrimitives.WriteUInt32BigEndian(buf, (uint)bytes.Length);
            stream.Write(buf);
        }
        stream.Write(bytes);
    }

    private static void WriteBinary(Stream stream, byte[] bytes)
    {
        if (bytes.Length <= 0xFF)
        {
            stream.WriteByte(0xC4);
            stream.WriteByte((byte)bytes.Length);
        }
        else if (bytes.Length <= 0xFFFF)
        {
            stream.WriteByte(0xC5);
            Span<byte> buf = stackalloc byte[2];
            BinaryPrimitives.WriteUInt16BigEndian(buf, (ushort)bytes.Length);
            stream.Write(buf);
        }
        else
        {
            stream.WriteByte(0xC6);
            Span<byte> buf = stackalloc byte[4];
            BinaryPrimitives.WriteUInt32BigEndian(buf, (uint)bytes.Length);
            stream.Write(buf);
        }
        stream.Write(bytes);
    }

    private static void WriteInteger(Stream stream, long value)
    {
        if (value >= 0)
        {
            if (value <= 0x7F) stream.WriteByte((byte)value);
            else if (value <= 0xFF) { stream.WriteByte(0xCC); stream.WriteByte((byte)value); }
            else if (value <= 0xFFFF) WriteUInt16(stream, 0xCD, (ushort)value);
            else if (value <= 0xFFFFFFFFL) WriteUInt32(stream, 0xCE, (uint)value);
            else WriteUInt64(stream, 0xCF, (ulong)value);
        }
        else
        {
            if (value >= -32) stream.WriteByte(unchecked((byte)(sbyte)value));
            else if (value >= sbyte.MinValue) { stream.WriteByte(0xD0); stream.WriteByte(unchecked((byte)(sbyte)value)); }
            else if (value >= short.MinValue) { stream.WriteByte(0xD1); Span<byte> b = stackalloc byte[2]; BinaryPrimitives.WriteInt16BigEndian(b, (short)value); stream.Write(b); }
            else if (value >= int.MinValue) { stream.WriteByte(0xD2); Span<byte> b = stackalloc byte[4]; BinaryPrimitives.WriteInt32BigEndian(b, (int)value); stream.Write(b); }
            else { stream.WriteByte(0xD3); Span<byte> b = stackalloc byte[8]; BinaryPrimitives.WriteInt64BigEndian(b, value); stream.Write(b); }
        }
    }

    private static void WriteUInt16(Stream s, byte tag, ushort v) { s.WriteByte(tag); Span<byte> b = stackalloc byte[2]; BinaryPrimitives.WriteUInt16BigEndian(b, v); s.Write(b); }
    private static void WriteUInt32(Stream s, byte tag, uint v) { s.WriteByte(tag); Span<byte> b = stackalloc byte[4]; BinaryPrimitives.WriteUInt32BigEndian(b, v); s.Write(b); }
    private static void WriteUInt64(Stream s, byte tag, ulong v) { s.WriteByte(tag); Span<byte> b = stackalloc byte[8]; BinaryPrimitives.WriteUInt64BigEndian(b, v); s.Write(b); }

    private ref struct Reader(ReadOnlySpan<byte> data)
    {
        private readonly ReadOnlySpan<byte> _data = data;
        private int _offset;

        public object? ReadValue()
        {
            var tag = ReadByte();
            if (tag <= 0x7F) return (long)tag;
            if (tag >= 0xE0) return (long)(sbyte)tag;
            if ((tag & 0xE0) == 0xA0) return ReadString(tag & 0x1F);
            if ((tag & 0xF0) == 0x90) return ReadArray(tag & 0x0F);
            if ((tag & 0xF0) == 0x80) return ReadMap(tag & 0x0F);
            switch (tag)
            {
                case 0xC0: return null;
                case 0xC2: return false;
                case 0xC3: return true;
                case 0xC4: return ReadBytes(ReadByte());
                case 0xC5: return ReadBytes(ReadUInt16());
                case 0xC6: return ReadBytes(checked((int)ReadUInt32()));
                case 0xCA: return (double)BinaryPrimitives.ReadSingleBigEndian(ReadSpan(4));
                case 0xCB: return BinaryPrimitives.ReadDoubleBigEndian(ReadSpan(8));
                case 0xCC: return (long)ReadByte();
                case 0xCD: return (long)ReadUInt16();
                case 0xCE: return (long)ReadUInt32();
                case 0xCF: return (long)ReadUInt64();
                case 0xD0: return (long)(sbyte)ReadByte();
                case 0xD1: return (long)BinaryPrimitives.ReadInt16BigEndian(ReadSpan(2));
                case 0xD2: return (long)BinaryPrimitives.ReadInt32BigEndian(ReadSpan(4));
                case 0xD3: return BinaryPrimitives.ReadInt64BigEndian(ReadSpan(8));
                case 0xD9: return ReadString(ReadByte());
                case 0xDA: return ReadString(ReadUInt16());
                case 0xDB: return ReadString(checked((int)ReadUInt32()));
                case 0xDC: return ReadArray(ReadUInt16());
                case 0xDD: return ReadArray(checked((int)ReadUInt32()));
                case 0xDE: return ReadMap(ReadUInt16());
                case 0xDF: return ReadMap(checked((int)ReadUInt32()));
                case 0xD4: _offset += 2; return null;
                case 0xD5: _offset += 3; return null;
                case 0xD6: _offset += 5; return null;
                case 0xD7: _offset += 9; return null;
                case 0xD8: _offset += 17; return null;
                case 0xC7: { var len = ReadByte(); _offset += 1 + len; return null; }
                case 0xC8: { var len = ReadUInt16(); _offset += 1 + len; return null; }
                case 0xC9: { var len = checked((int)ReadUInt32()); _offset += 1 + len; return null; }
                default: throw new InvalidDataException($"Unsupported MessagePack tag 0x{tag:X2}");
            }
        }

        private Dictionary<string, object?> ReadMap(int count)
        {
            var map = new Dictionary<string, object?>(count, StringComparer.Ordinal);
            for (var i = 0; i < count; i++)
            {
                var key = ReadValue()?.ToString() ?? string.Empty;
                map[key] = ReadValue();
            }
            return map;
        }

        private List<object?> ReadArray(int count)
        {
            var list = new List<object?>(count);
            for (var i = 0; i < count; i++)
            {
                list.Add(ReadValue());
            }
            return list;
        }

        private string ReadString(int length) => Encoding.UTF8.GetString(ReadSpan(length));

        private byte[] ReadBytes(int length) => ReadSpan(length).ToArray();

        private byte ReadByte()
        {
            if (_offset >= _data.Length) throw new InvalidDataException("Unexpected end of MessagePack data.");
            return _data[_offset++];
        }

        private ushort ReadUInt16()
        {
            var span = ReadSpan(2);
            return BinaryPrimitives.ReadUInt16BigEndian(span);
        }

        private uint ReadUInt32()
        {
            var span = ReadSpan(4);
            return BinaryPrimitives.ReadUInt32BigEndian(span);
        }

        private ulong ReadUInt64()
        {
            var span = ReadSpan(8);
            return BinaryPrimitives.ReadUInt64BigEndian(span);
        }

        private ReadOnlySpan<byte> ReadSpan(int length)
        {
            if (length < 0 || _offset + length > _data.Length) throw new InvalidDataException("Unexpected end of MessagePack data.");
            var span = _data.Slice(_offset, length);
            _offset += length;
            return span;
        }
    }
}
