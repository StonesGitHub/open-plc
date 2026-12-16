// A cross-platform check of the exact archive handling used by the Windows worker.
// No Siemens/Beckhoff runtime is loaded by this test.
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Xml.Linq;

const string target = "Line/PLC/POUs/FB_PackCell.TcPOU";
const string code = """
FUNCTION_BLOCK FB_PackCell
VAR_OUTPUT
    Ready : BOOL;
END_VAR
// END_VAR is a comment
Ready := TRUE;
END_FUNCTION_BLOCK
""";
var files = new Dictionary<string, string> {
    ["Test.sln"] = "Project(\"{A}\") = \"Line\", \"Line\\Line.tsproj\", \"{B}\"\nEndProject",
    ["Line/Line.tsproj"] = """<TcSmProject><Project><Plc><Project PrjFilePath="PLC\Cell.plcproj"/></Plc></Project></TcSmProject>""",
    ["Line/PLC/Cell.plcproj"] = """<Project xmlns="urn:test"><ItemGroup><Compile Include="POUs\FB_PackCell.TcPOU"/></ItemGroup></Project>""",
    [target] = """<TcPlcObject><POU Name="FB_PackCell" Id="{POU}"><Declaration>FUNCTION_BLOCK FB_PackCell</Declaration><Implementation><ST>Ready := FALSE;</ST></Implementation><Method Name="KeepMe"/></POU></TcPlcObject>""",
};
void Check(string label, Dictionary<string, string> data, bool reject, string source = code, string path = target)
{
    var dir = Directory.CreateTempSubdirectory().FullName;
    try
    {
        File.WriteAllText(Path.Combine(dir, "target.txt"), path);
        if (source != null) File.WriteAllText(Path.Combine(dir, "candidate.txt"), source);
        var archive = Path.Combine(dir, "input.zip");
        using (var zip = ZipFile.Open(archive, ZipArchiveMode.Create))
        foreach (var file in data)
        {
            using var writer = new StreamWriter(zip.CreateEntry(file.Key).Open());
            writer.Write(file.Value);
        }
        Workspace w;
        try
        {
            w = new Workspace(dir);
            w.PrepareTwinCat();
        }
        catch (InvalidDataException) when (reject) { Console.WriteLine("PASS " + label); return; }
        if (reject) throw new Exception("Invalid project accepted: " + label);
        var pou = XDocument.Load(Path.Combine(w.Root, target)).Root.Element("POU");
        var body = pou.Element("Implementation").Element("ST").Value;
        if (pou.Attribute("Id").Value != "{POU}" || pou.Element("Method").Attribute("Name").Value != "KeepMe" ||
            (source != null ? !body.EndsWith("Ready := TRUE;") || !body.Contains("// END_VAR") : body != "Ready := FALSE;"))
            throw new Exception("Incorrect POU substitution");
        using var original = ZipFile.OpenRead(archive);
        using var reader = new StreamReader(original.GetEntry(target).Open());
        if (reader.ReadToEnd() != data[target]) throw new Exception("Original archive mutated");
        Console.WriteLine("PASS " + label);
    }
    finally { Directory.Delete(dir, true); }
}
Check("replace one POU and preserve identity", files, false);
Check("retain original code without source", files, false, null);
Check("name mismatch", files, true, code.Replace("FB_PackCell", "FB_Other"));
Check("non-member target", new(files) {["extra.TcPOU"] = files[target]}, true, code, "extra.TcPOU");
Check("directory traversal", new(files) {["../escape"] = ""}, true);
Check("duplicate names ignoring case", new(files) {["test.SLN"] = ""}, true);
Check("build task", new(files) {["Line/PLC/Cell.plcproj"] = "<Project><Exec/></Project>"}, true);
Check("script", new(files) {["extra.ps1"] = ""}, true);
Check("ambiguous solution", new(files) {["Test2.sln"] = ""}, true);
Check("graphical POU", new(files) {[target] = files[target].Replace("ST>", "LD>")}, true);
Check("project outside archive", new(files) {["Test.sln"] = files["Test.sln"].Replace("Line\\", "..\\")}, true);
