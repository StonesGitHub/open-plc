using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

// These checks reduce accidental misuse. They do not make an arbitrary vendor
// project safe to open. The host must approve the exact archive before this code runs.
internal sealed class Workspace
{
    internal readonly string Root;
    internal readonly string Archive;
    internal readonly bool Zap;
    internal readonly string Target;
    internal readonly string Source;
    internal string Solution;
    internal string SystemProject;

    internal Workspace(string dir)
    {
        Root = Path.Combine(dir, "copy");
        Directory.CreateDirectory(Root);
        Zap = File.Exists(Path.Combine(dir, "input.zap20"));
        Archive = Path.Combine(dir, Zap ? "input.zap20" : "input.zip");
        Target = File.ReadAllText(Path.Combine(dir, "target.txt"));
        string candidate = Path.Combine(dir, "candidate.txt");
        Source = File.Exists(candidate) ? File.ReadAllText(candidate) : null;
        ValidateAndExtract();
    }

    internal string OneFile(string extension)
    {
        var files = Directory.EnumerateFiles(Root, "*", SearchOption.AllDirectories)
            .Where(f => Path.GetExtension(f).Equals(extension, StringComparison.OrdinalIgnoreCase)).ToList();
        if (files.Count != 1) throw new InvalidDataException("工程中需要且只能有一个 " + extension);
        return files[0];
    }

    private static string Child(string root, string name)
    {
        string[] parts = name.Split('/', '\\');
        if (parts.Any(p => p.Length == 0 || p.EndsWith(".") || p.EndsWith(" ") ||
            Regex.IsMatch(p, @"[\x00-\x1f:*?""<>|]|^(CON|NUL|PRN|AUX|COM\d|LPT\d)(\.|$)", RegexOptions.IgnoreCase)))
            throw new InvalidDataException("不支持绝对路径、目录回退或保留文件名");
        return Path.Combine(root, String.Join(Path.DirectorySeparatorChar.ToString(), parts));
    }

    private void ValidateAndExtract()
    {
        long budget = 512L * 1024 * 1024;
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        byte[] buffer = new byte[81920];
        using (var archive = ZipFile.OpenRead(Archive))
        {
            if (archive.Entries.Count > 20000) throw new InvalidDataException("文件数量超过 20000");
            foreach (var entry in archive.Entries)
            {
                var name = entry.FullName.TrimEnd('/', '\\');
                string path = Child(Root, name);
                if (!names.Add(path) || ((entry.ExternalAttributes >> 16) & 0xF000) == 0xA000 ||
                    (entry.ExternalAttributes & 0x400) != 0)
                    throw new InvalidDataException("工程包有重复路径或链接");
                if (name.Length != entry.FullName.Length)
                {
                    if (entry.Length != 0) throw new InvalidDataException("目录条目异常");
                    continue;
                }
                if (Regex.IsMatch(name, @"\.(bat|cmd|ps1|vbs|js|exe|com|dll|lnk|targets|props|user|suo)$", RegexOptions.IgnoreCase))
                    throw new InvalidDataException("请从工程中移除可执行文件、构建脚本和用户设置");
                if (entry.Length > budget) throw new InvalidDataException("工程展开超过 512 MiB");
                // For .zap20 discard the preflight stream. Openness performs its own retrieval.
                if (!Zap) Directory.CreateDirectory(Path.GetDirectoryName(path));
                using (Stream dest = Zap ? Stream.Null : new FileStream(path, FileMode.CreateNew))
                using (Stream raw = entry.Open())
                {
                    long read = 0;
                    int count;
                    while ((count = raw.Read(buffer, 0, buffer.Length)) != 0)
                    {
                        if ((budget -= count) < 0 || (read += count) > entry.Length)
                            throw new InvalidDataException("压缩包展开后长度超限");
                        dest.Write(buffer, 0, count);
                    }
                    if (read != entry.Length) throw new InvalidDataException("压缩包已截断");
                }
            }
        }
    }

    private static XDocument LoadXml(string file)
    {
        var settings = new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit,
            XmlResolver = null, MaxCharactersInDocument = 32 * 1024 * 1024 };
        using (var reader = XmlReader.Create(file, settings))
            return XDocument.Load(reader, LoadOptions.PreserveWhitespace);
    }

    private static XDocument LoadProject(string path)
    {
        XDocument project = LoadXml(path);
        foreach (var node in project.Descendants())
            if (Regex.IsMatch(node.Name.LocalName,
                @"^(Exec|UsingTask|Import|Target|ProjectReference|PreBuildEvent|PostBuildEvent|BuildEvents?)$", RegexOptions.IgnoreCase))
                throw new InvalidDataException("不接受包含构建任务、脚本或外部工程引用的项目");
        return project;
    }

    internal void PrepareTwinCat()
    {
        Solution = OneFile(".sln");
        SystemProject = OneFile(".tsproj");
        string[] projects = File.ReadLines(Solution)
            .Where(l => l.TrimStart().StartsWith("Project(", StringComparison.OrdinalIgnoreCase)).ToArray();
        if (projects.Length != 1) throw new InvalidDataException("仅支持单一系统工程的解决方案");
        var sln = Regex.Match(projects[0], @"=\s*""[^""]+""\s*,\s*""([^""]+\.tsproj)""", RegexOptions.IgnoreCase);
        if (!sln.Success || !String.Equals(Child(Path.GetDirectoryName(Solution), sln.Groups[1].Value),
                SystemProject, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("解决方案未引用此 .tsproj");

        var files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var plcRefs = LoadProject(SystemProject).Descendants().Attributes("PrjFilePath")
            .Select(a => a.Value).Where(s => s.EndsWith(".plcproj", StringComparison.OrdinalIgnoreCase)).ToArray();
        if (plcRefs.Length == 0) throw new InvalidDataException("未找到内嵌 PLC 工程引用");
        foreach (var plc in plcRefs)
        {
            string path = Child(Path.GetDirectoryName(SystemProject), plc);
            foreach (var item in LoadProject(path).Descendants().Where(n => n.Name.LocalName == "Compile"))
            {
                string include = Child(Path.GetDirectoryName(path), (string)item.Attribute("Include") ?? "");
                if (!File.Exists(include)) throw new InvalidDataException("PLC 工程所引用的文件缺失");
                if (!item.AncestorsAndSelf().Attributes("Condition").Any() &&
                    !item.Elements().Any(e => e.Name.LocalName == "ExcludedFromBuild"))
                    files.Add(include);
            }
        }
        if (Source == null) return;
        string target = Child(Root, Target);
        if (!target.EndsWith(".TcPOU", StringComparison.OrdinalIgnoreCase) || !files.Contains(target))
            throw new InvalidDataException("目标必须是当前 PLC 工程无条件编译的 .TcPOU 文件");
        PatchPou(target, Source);
    }

    private static void PatchPou(string target, string source)
    {
        var xml = LoadXml(target);
        var pou = xml.Element("TcPlcObject")?.Element("POU");
        var declaration = pou?.Element("Declaration");
        var st = pou?.Element("Implementation")?.Element("ST");
        if (declaration == null || st == null) throw new InvalidDataException("仅支持 ST 主体的 TwinCAT POU");
        // Keep all offsets against the original, including comments. Never strip ST from the payload.
        string visible = Regex.Replace(source, @"//[^\r\n]*|\(\*[\s\S]*?\*\)|'(?:\$'|[^'])*'",
            m => new String(' ', m.Length), RegexOptions.None, TimeSpan.FromSeconds(1));
        var head = Regex.Match(visible, @"^\s*(FUNCTION_BLOCK|PROGRAM|FUNCTION)\s+([a-z_]\w*)\b", RegexOptions.IgnoreCase);
        var end = Regex.Match(visible, @"\bEND_(FUNCTION_BLOCK|PROGRAM|FUNCTION)\b\s*;?\s*$", RegexOptions.IgnoreCase);
        var boundaries = Regex.Matches(visible, @"\bEND_VAR\b", RegexOptions.IgnoreCase);
        if (!head.Success || !end.Success || boundaries.Count == 0 ||
            !String.Equals(head.Groups[1].Value, end.Groups[1].Value, StringComparison.OrdinalIgnoreCase) ||
            !String.Equals(head.Groups[2].Value, (string)pou.Attribute("Name"), StringComparison.OrdinalIgnoreCase) ||
            !Regex.IsMatch(declaration.Value, @"\b" + head.Groups[1].Value + @"\s+" + head.Groups[2].Value + @"\b", RegexOptions.IgnoreCase))
            throw new InvalidDataException("需要与目标同名同类型、含变量声明的完整 ST POU");
        var last = boundaries[boundaries.Count - 1];
        int split = last.Index + last.Length;
        if (split >= end.Index) throw new InvalidDataException("ST 声明和实现分界无效");
        declaration.ReplaceNodes(new XCData(source.Substring(0, split).TrimEnd()));
        st.ReplaceNodes(new XCData(source.Substring(split, end.Index - split).Trim()));
        xml.Save(target, SaveOptions.DisableFormatting);
    }
}
