using System.IO.Compression;
using System.Text;
using System.Text.Json;
using Siemens.Engineering;
using Siemens.Engineering.SW;
using static Siemens.Engineering.TiaPortal;

static void Check(bool ok, string context = "Unexpected response")
{
    if (!ok) throw new InvalidOperationException(context);
}

static JsonElement Run(object query, bool zap = false, bool candidate = false)
{
    Calls.Clear();
    string dir = Directory.CreateTempSubdirectory("plc-source-").FullName;
    try
    {
        string file = Path.Combine(dir, zap ? "input.zap20" : "input.zip");
        using (var zip = ZipFile.Open(file, ZipArchiveMode.Create))
            zip.CreateEntry("Sample/Line.ap20");
        byte[] original = File.ReadAllBytes(file);
        File.WriteAllText(Path.Combine(dir, "target.txt"), "");
        File.WriteAllText(Path.Combine(dir, "query.json"), query as string ?? JsonSerializer.Serialize(query));
        if (candidate) File.WriteAllText(Path.Combine(dir, "candidate.txt"), "must never be applied");
        Tia.Synthetic().Read(dir);
        Check(File.ReadAllBytes(file).SequenceEqual(original), "Input archive was modified");
        Check(!Directory.EnumerateFiles(dir, "*.scl", SearchOption.AllDirectories).Any(), "SCL file leaked");
        Check(!Directory.EnumerateFiles(dir, "*.xml", SearchOption.AllDirectories).Any(), "XML file leaked");
        byte[] bytes = File.ReadAllBytes(Path.Combine(dir, "report.json"));
        Check(bytes.Length <= 4 * 1024 * 1024, "Oversized report");
        using var doc = JsonDocument.Parse(bytes);
        if (Calls.Count > 0)
        {
            Check(Calls[0] == "WithoutUserInterface" && Calls[1] == (zap ? "Retrieve Secondary" : "Open Secondary"),
                string.Join(", ", Calls));
            Check(Calls[^2] == "Close" && Calls[^1] == "Dispose", string.Join(", ", Calls));
        }
        return doc.RootElement.Clone();
    }
    finally { Directory.Delete(dir, true); }
}

static void Fail(object query, string expected, bool candidate = false, bool generated = false)
{
    var response = Run(query, candidate: candidate);
    Check(response.EnumerateObject().Count() == 1 && response.TryGetProperty("error", out var why) &&
        why.GetString().Contains(expected), response.ToString());
    Check(Calls.Any(s => s.StartsWith("Generate ")) == generated, string.Join(", ", Calls));
}

static object Select(string plc, string block, params string[] groups) => new { action = "read", plc, block, groups };
var catalog = new { action = "catalog" };
const string code = "FUNCTION_BLOCK \"FB_Motor\"\r\n// 电池装配 🔋\r\nBEGIN\r\nEND_FUNCTION_BLOCK\r\n";

Fixture = new Project();
var line = new PlcSoftware("Line-A");
Fixture.Add(line);
Fixture.Add(new object()); // non-PLC container
Fixture.UngroupedDevicesGroup.Add(line); // a repeated reference is still one PLC
var other = new PlcSoftware("Line-B");
Fixture.UngroupedDevicesGroup.Add(other);
other.BlockGroup.Blocks.Add(new SourceBlock("FB_Motor", "other PLC"));
var third = new PlcSoftware("Line-C");
Fixture.DeviceGroups.Add(new DeviceGroup { Groups = { new DeviceGroup() } });
Fixture.DeviceGroups[0].Groups[0].Add(third);
third.BlockGroup.Blocks.Add(new SourceBlock("FB_Motor", "grouped PLC"));

line.BlockGroup.Blocks.Add(new SourceBlock("FB_Motor", "root"));
var nested = line.BlockGroup.Add("电驱").Add("M1");
var motor = new SourceBlock("FB_Motor", "\ufeff" + code);
nested.Blocks.Add(motor);
var report = Run(catalog);
Check(report.TryGetProperty("items", out var items), report.ToString());
Check(report.GetProperty("action").GetString() == "catalog" && items.GetArrayLength() == 4);
Check(items.EnumerateArray().All(item => item.EnumerateObject().Count() == 6 &&
    item.GetProperty("readable").GetBoolean() && item.GetProperty("language").GetString() == "SCL"));
Check(!report.TryGetProperty("source", out _) && Calls.Count == 4);
Console.WriteLine("PASS 1  root, ungrouped, nested PLCs and metadata-only catalog");

var query = Select("Line-A", "FB_Motor", "电驱", "M1");
foreach (bool zap in new[] { false, true })
{
    var result = Run(query, zap);
    Check(result.TryGetProperty("source", out var source) && source.GetString() == code, result.ToString());
    Check(result.GetProperty("action").GetString() == "read" && result.EnumerateObject().Count() == 3);
    var item = result.GetProperty("item");
    Check(item.GetProperty("groups")[0].GetString() == "电驱" && item.GetProperty("plc").GetString() == "Line-A");
    Check(Calls.Count == 5 && Calls[2] == "Generate None FB_Motor");
}
Check(Run(Select("Line-B", "FB_Motor")).GetProperty("source").GetString() == "other PLC");
Check(Run(Select("Line-A", "FB_Motor")).GetProperty("source").GetString() == "root");
Check(Run(Select("Line-C", "FB_Motor")).GetProperty("source").GetString() == "grouped PLC");
Fail(Select("Line-A", "fb_motor", "电驱", "M1"), "未找到");
Fail(Select("Line-A", "FB_Motor", "M1", "电驱"), "未找到");
Console.WriteLine("PASS 2  ZIP/ZAP secondary opens, exact block identity, single SCL, BOM and line endings");

var duplicate = new PlcSoftware("Line-A");
duplicate.BlockGroup.Blocks.Add(new SourceBlock("FB_Motor"));
Fixture.Add(duplicate);
Fail(Select("Line-A", "FB_Motor"), "歧义");
var duplicates = Run(catalog).GetProperty("items").EnumerateArray().Where(i =>
    i.GetProperty("note").GetString().Contains("歧义")).ToArray();
Check(duplicates.Length == 2 && duplicates.All(i => !i.GetProperty("readable").GetBoolean()));
Check(Run(query).GetProperty("source").GetString() == code);
Console.WriteLine("PASS 3  ambiguous matches fail closed and unrelated paths remain readable");

nested.Blocks.Add(new SourceBlock("Locked") { Locked = true });
nested.Blocks.Add(new SourceBlock("Missing") { Locked = null });
nested.Blocks.Add(new Block("Unsupported"));
foreach (var lang in new[] { ProgrammingLanguage.LAD, ProgrammingLanguage.GRAPH })
{
    var graphical = new Block(lang.ToString()) { ProgrammingLanguage = lang };
    nested.Blocks.Add(graphical);
    var path = Select("Line-A", lang.ToString(), "电驱", "M1");
    Check(Run(path).GetProperty("source").GetString() == "<Document>" + lang + "</Document>");
    Check(Calls.Count == 5 && Calls[2] == "Export WithDefaults " + lang);
    graphical.Locked = true;
    Fail(path, "受专有技术保护");
    Check(!Calls.Any(c => c.StartsWith("Export ")));
}
Console.WriteLine("PASS    read-only LAD and GRAPH XML exports and protected blocks");
foreach (var lang in new[] { ProgrammingLanguage.STL, ProgrammingLanguage.DB })
{
    nested.Blocks.Add(new SourceBlock(lang.ToString()) { ProgrammingLanguage = lang });
    Fail(Select("Line-A", lang.ToString(), "电驱", "M1"), "仅支持 SCL");
}
Fail(Select("Line-A", "Locked", "电驱", "M1"), "受专有技术保护");
Fail(Select("Line-A", "Missing", "电驱", "M1"), "确认块保护状态");
Fail(Select("Line-A", "Unsupported", "电驱", "M1"), "不支持生成");
line.ExternalSourceGroup.Denied = true;
Fail(query, "手动导出", generated: true);
line.ExternalSourceGroup.Denied = false;
Fixture.IsPrimary = true;
Fail(query, "只读");
Fixture.IsPrimary = false;
Console.WriteLine("PASS 4  unsupported languages, protection, missing interface, SDK denial and primary rejection");

nested.Blocks.Add(new SourceBlock("Invalid/Name"));
var deepest = line.BlockGroup;
for (int i = 0; i < 33; i++) deepest = deepest.Add("G");
deepest.Blocks.Add(new SourceBlock("TooDeep"));
var unavailable = Run(catalog).GetProperty("items").EnumerateArray().Where(i =>
    i.GetProperty("note").GetString().Contains("路径")).ToArray();
Check(unavailable.Length == 2 && unavailable.All(i => !i.GetProperty("readable").GetBoolean()));
Check(Run(query).GetProperty("source").GetString() == code);
foreach (string bad in new[] { "..", ".", "a/b", "a\\b", "", "\t", " a", "a ", "x:y", "a\u009F", new string('x', 257) })
{
    Fail(Select("Line-A", bad), "参数无效");
    Check(Calls.Count == 0);
}
Fail(Select("Line-A", "FB_Motor", Enumerable.Repeat("g", 33).ToArray()), "参数无效");
Fail(new { action = "catalog", source = "x" }, "参数无效");
Fail(new { action = "read", plc = "p", groups = new[] { 5 }, block = "b" }, "参数无效");
Fail("""{"action":"catalog","action":"catalog"}""", "参数无效");
Fail(new string(' ', 65537), "64 KiB");
Fail(catalog, "编译参数", candidate: true);
Console.WriteLine("PASS 5  invalid names and deep paths isolated, unknown fields and malformed queries rejected");

foreach (var bytes in new[] { new byte[] { 0xff }, new byte[] { 0 }, new byte[] { 32 }, Array.Empty<byte>() })
{
    motor.Source = bytes;
    Fail(query, "SCL 源码", generated: true);
}
motor.Source = Encoding.UTF8.GetBytes(new string('x', 1024 * 1024));
Check(Run(query).GetProperty("source").GetString().Length == 1024 * 1024);
motor.Source = Encoding.UTF8.GetBytes(new string('x', 1024 * 1024 + 1));
Fail(query, "1 MiB", generated: true);
Console.WriteLine("PASS 6  strict UTF-8, NUL/empty content and 1 MiB boundary");

Fixture = new Project();
var large = new PlcSoftware("Large");
Fixture.Add(large);
for (int i = 0; i < 2000; i++) large.BlockGroup.Blocks.Add(new SourceBlock("FB" + i));
Check(Run(catalog).GetProperty("items").GetArrayLength() == 2000);
large.BlockGroup.Blocks.Add(new SourceBlock("Overflow"));
Fail(catalog, "2000");
large.BlockGroup.Blocks.RemoveAt(2000);
var group = large.BlockGroup;
for (int i = 0; i < 4; i++) group = group.Add(new string('组', 256));
group.Blocks.AddRange(large.BlockGroup.Blocks);
large.BlockGroup.Blocks.Clear();
Fail(catalog, "4 MiB");
Console.WriteLine("PASS 7  2000-item cap and serialized 4 MiB response cap");

foreach (bool zap in new[] { false, true })
{
    Calls.Clear();
    string dir = Directory.CreateTempSubdirectory("plc-build-").FullName;
    try
    {
        using (var zip = ZipFile.Open(Path.Combine(dir, zap ? "input.zap20" : "input.zip"), ZipArchiveMode.Create))
            zip.CreateEntry("Sample/Line.ap20");
        File.WriteAllText(Path.Combine(dir, "target.txt"), "Large");
        Check(Tia.Synthetic().Build(new Workspace(dir), new StringBuilder()));
        Check(Calls.SequenceEqual(new[] { "WithoutUserInterface", zap ? "Retrieve Primary" : "Open Primary",
            "Compile Large", "Close", "Dispose" }), string.Join(", ", Calls));
    }
    finally { Directory.Delete(dir, true); }
}
Console.WriteLine("PASS 8  legacy compile path stays separate for ZIP and ZAP");
