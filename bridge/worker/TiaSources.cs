using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Xml;
using System.Xml.Linq;

// The secondary project never enters the compiler path. Only a selected SDK
// object, not a browser-supplied path, can be passed to GenerateSource.
internal sealed partial class Tia
{
    private const int SourceLimit = 1024 * 1024;
    private const int ReplyLimit = 4 * 1024 * 1024;
    private const int GroupLimit = 32;
    private static readonly UTF8Encoding StrictUtf8 = new UTF8Encoding(false, true);

    [DataContract]
    private sealed class Item
    {
        [DataMember] internal string plc;
        [DataMember] internal string[] groups;
        [DataMember] internal string block;
        [DataMember] internal string language;
        [DataMember] internal bool readable;
        [DataMember] internal string note;

        // Only protocol fields above are serialized. NUL cannot occur in a name.
        internal string Key => String.Join("\0", new[] { plc }.Concat(groups).Concat(new[] { block }));
        internal object Owner;
        internal object Block;
    }

    [DataContract]
    private sealed class Report
    {
        [DataMember(EmitDefaultValue = false)] internal string action;
        [DataMember(EmitDefaultValue = false)] internal Item[] items;
        [DataMember(EmitDefaultValue = false)] internal Item item;
        [DataMember(EmitDefaultValue = false)] internal string source;
        [DataMember(EmitDefaultValue = false)] internal string error;
    }

    private static bool Label(string s, int limit)
    {
        if (String.IsNullOrWhiteSpace(s) || s.Length > limit || s.Trim() != s ||
            s[0] == '\uFEFF' || s[s.Length - 1] == '\uFEFF' || s.Any(Char.IsControl)) return false;
        try { StrictUtf8.GetByteCount(s); return true; }
        catch (EncoderFallbackException) { return false; }
    }

    private static bool ValidName(string s) => Label(s, 256) && s != "." && s != ".." &&
        s.IndexOfAny("/\\:*?\"<>|".ToCharArray()) < 0;

    // JsonReaderWriterFactory preserves duplicate fields and distinguishes strings
    // from numbers. Avoid accepting serializer coercions such as "groups": null.
    private static Item Query(string path)
    {
        if (new FileInfo(path).Length > 64 * 1024) throw new InvalidDataException("读取参数超过 64 KiB");
        try
        {
            byte[] data = File.ReadAllBytes(path);
            StrictUtf8.GetCharCount(data);
            var quota = new XmlDictionaryReaderQuotas { MaxDepth = 5, MaxStringContentLength = 256 };
            using (var reader = JsonReaderWriterFactory.CreateJsonReader(data, 0, data.Length, StrictUtf8, quota, null))
            {
                XElement root = XDocument.Load(reader, LoadOptions.PreserveWhitespace).Root;
                if ((string)root.Attribute("type") != "object") throw new FormatException();
                var fields = root.Elements().ToDictionary(e => e.Name.LocalName);
                string Text(XElement e) => (string)e.Attribute("type") == "string" ? e.Value : null;
                string action = Text(fields["action"]);
                if (action == "catalog" && fields.Count == 1) return null;
                if (action != "read" || fields.Count != 4 || (string)fields["groups"].Attribute("type") != "array")
                    throw new FormatException();
                var q = new Item { plc = Text(fields["plc"]), block = Text(fields["block"]),
                    groups = fields["groups"].Elements().Select(Text).ToArray() };
                if (!ValidName(q.plc) || !ValidName(q.block) || q.groups.Length > GroupLimit ||
                    !q.groups.All(ValidName)) throw new FormatException();
                return q;
            }
        }
        catch (Exception) { throw new InvalidDataException("TIA 读取参数无效，请从清单重新选择程序块"); }
    }

    private static string Reason(object block, string language, Type canGenerate)
    {
        if (language != "SCL" && language != "LAD" && language != "GRAPH")
            return "仅支持 SCL、LAD 和 GRAPH 程序块";
        try
        {
            if ((bool)((dynamic)block).IsKnowHowProtected) return "块受专有技术保护";
        }
        catch (Exception) { return "无法确认块保护状态"; }
        if (language != "SCL")
            return block.GetType().GetMethods().Any(m => m.Name == "Export" &&
                m.GetParameters().Length == 2 && m.GetParameters()[0].ParameterType == typeof(FileInfo) &&
                m.GetParameters()[1].ParameterType.FullName == "Siemens.Engineering.ExportOptions")
                ? "" : "此块不支持 XML 导出";
        return canGenerate.IsInstanceOfType(block) ? "" : "此块不支持生成外部源";
    }

    private Item[] Catalog()
    {
        var canGenerate = TypeOf("SW.ExternalSources.IGenerateSource");
        var entries = new List<Item>();
        foreach (dynamic plc in candidates)
        {
            string name = plc.Name;
            var todo = new Stack<(object Group, string[] Path, bool Valid)>();
            todo.Push(((object)plc.BlockGroup, Array.Empty<string>(), ValidName(name)));
            while (todo.Count > 0)
            {
                var current = todo.Pop();
                dynamic group = current.Group;
                foreach (dynamic block in (IEnumerable)group.Blocks)
                {
                    if (entries.Count >= 2000) throw new InvalidDataException("工程超过 2000 个程序块，无法完整列出");
                    string blockName = block.Name;
                    string language;
                    try { language = block.ProgrammingLanguage.ToString(); }
                    catch (Exception) { language = null; }
                    if (!Label(language, 64)) language = "Unknown";
                    bool valid = current.Valid && ValidName(blockName);
                    string note = valid ? Reason((object)block, language, canGenerate) : "路径超限或含不支持的名称";
                    entries.Add(new Item {
                        plc = ValidName(name) ? name : "[PLC 名称不可用]",
                        groups = current.Path, block = ValidName(blockName) ? blockName : "[块名称不可用]",
                        language = language, readable = note == "", note = note, Owner = plc, Block = block
                    });
                }
                foreach (dynamic sub in (IEnumerable)group.Groups)
                {
                    string subName = sub.Name;
                    bool fits = current.Path.Length < GroupLimit;
                    var path = fits ? current.Path.Concat(new[] {
                        ValidName(subName) ? subName : "[组名称不可用]" }).ToArray() : current.Path;
                    todo.Push(((object)sub, path, current.Valid && fits && ValidName(subName)));
                }
            }
        }
        foreach (var same in entries.GroupBy(item => item.Key, StringComparer.Ordinal).Where(g => g.Count() > 1))
        {
            foreach (var item in same)
            {
                item.readable = false;
                item.note = "PLC、分组和块名称有歧义";
            }
        }
        return entries.ToArray();
    }

    private void Generate(Item item, FileInfo destination)
    {
        object group = ((dynamic)item.Owner).ExternalSourceGroup;
        Type contract = TypeOf("SW.ExternalSources.IGenerateSource");
        var generator = group.GetType().GetMethods().Single(m =>
        {
            var p = m.GetParameters();
            return m.Name == "GenerateSource" && p.Length == 3 &&
                p[0].ParameterType == typeof(IEnumerable<>).MakeGenericType(contract) &&
                p[1].ParameterType == typeof(FileInfo) && p[2].ParameterType.IsEnum &&
                p[2].ParameterType.Name == "GenerateOptions";
        });
        var options = Enum.Parse(generator.GetParameters()[2].ParameterType, "None");
        Array only = Array.CreateInstance(contract, 1);
        only.SetValue(item.Block, 0);
        generator.Invoke(group, new object[] { only, destination, options });
    }

    private string Export(Item item, string dir)
    {
        bool xml = item.language != "SCL";
        string title = xml ? "图形块 XML" : "SCL 源码";
        string path = Path.Combine(dir, Guid.NewGuid().ToString("N") + (xml ? ".xml" : ".scl"));
        try
        {
            try
            {
                if (xml)
                {
                    Type options = TypeOf("ExportOptions");
                    var export = item.Block.GetType().GetMethod("Export", new[] { typeof(FileInfo), options });
                    export.Invoke(item.Block, new object[] { new FileInfo(path), Enum.Parse(options, "WithDefaults") });
                }
                else Generate(item, new FileInfo(path));
            }
            catch (Exception)
            {
                throw new InvalidDataException("TIA V20 在只读模式下未能生成此块，请检查权限和块状态，或在 TIA 手动导出" + title);
            }
            if (new FileInfo(path).Length > SourceLimit + 3) throw new InvalidDataException(title + "超过 1 MiB");
            byte[] bytes = File.ReadAllBytes(path);
            int start = bytes.Length >= 3 && bytes[0] == 0xef && bytes[1] == 0xbb && bytes[2] == 0xbf ? 3 : 0;
            if (bytes.Length - start > SourceLimit) throw new InvalidDataException(title + "超过 1 MiB");
            string source;
            try { source = StrictUtf8.GetString(bytes, start, bytes.Length - start); }
            catch (DecoderFallbackException) { throw new InvalidDataException(title + "需要 UTF-8 编码"); }
            if (source.Contains("\0") || String.IsNullOrWhiteSpace(source.Trim('\uFEFF')))
                throw new InvalidDataException(title + "为空或含空字节");
            return source;
        }
        finally { File.Delete(path); }
    }

    private Report Inspect(string dir)
    {
        Item query = Query(Path.Combine(dir, "query.json"));
        bool zap = File.Exists(Path.Combine(dir, "input.zap20"));
        if (zap == File.Exists(Path.Combine(dir, "input.zip")) ||
            File.Exists(Path.Combine(dir, "candidate.txt")) || new FileInfo(Path.Combine(dir, "target.txt")).Length != 0)
            throw new InvalidDataException("只读请求仅接受一份 TIA 工程，禁止携带编译参数");
        var work = new Workspace(dir);
        return WithProject(work, true, _ =>
        {
            var items = Catalog();
            if (query == null) return new Report { action = "catalog", items = items };
            Item selected = items.FirstOrDefault(item => item.Key == query.Key);
            if (selected == null) throw new InvalidDataException("未找到所选 PLC、分组和程序块");
            if (!selected.readable) throw new InvalidDataException(selected.note);
            return new Report { action = "read", item = selected, source = Export(selected, dir) };
        });
    }

    private static byte[] Encode(Report result)
    {
        // The ceiling also applies after JSON escaping and UTF-8 encoding.
        var bytes = new byte[ReplyLimit];
        using (var stream = new MemoryStream(bytes, true))
        {
            var settings = new DataContractJsonSerializerSettings { MaxItemsInObjectGraph = 100000 };
            try { new DataContractJsonSerializer(typeof(Report), settings).WriteObject(stream, result); }
            catch (NotSupportedException) { throw new InvalidDataException("TIA 读取报告超过 4 MiB"); }
            Array.Resize(ref bytes, (int)stream.Position);
            return bytes;
        }
    }

    internal void Read(string dir)
    {
        byte[] bytes;
        try { bytes = Encode(Inspect(dir)); }
        catch (InvalidDataException error) { bytes = Encode(new Report { error = error.Message }); }
        catch (Exception ex)
        {
            bytes = Encode(new Report { error = "请检查 TIA V20、Openness 授权、工程版本与只读权限 · " +
                ex.GetBaseException().GetType().Name });
        }
        File.WriteAllBytes(Path.Combine(dir, "report.json"), bytes);
    }
}
