using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

internal interface IMailbox : IDisposable
{
    string Identity { get; }
    byte[] Read();
    void Write(byte[] image);
}

// The driver exchanges only the dedicated test image. It never controls
// runtime start/stop and accepts neither PLC addresses nor ADS routes.
internal sealed class ScanSession
{
    private readonly IMailbox box;
    private readonly byte[] tag = new byte[8];
    private readonly int timeoutMs;
    private int seq;
    private bool ready;
    internal ScanSession(IMailbox box, string digest, int timeoutMs = 1800)
    {
        this.box = box;
        this.timeoutMs = timeoutMs;
        if (digest == null || digest.Length != 64) throw new InvalidDataException("摘要长度异常");
        for (int i=0; i<tag.Length; i++) tag[i]=Convert.ToByte(digest.Substring(2*i,2),16);
    }
    private byte[] Read()
    {
        byte[] r=box.Read();
        if (r == null || r.Length != 16 || r[0]!=0x50 || r[1]!=0x31)
            throw new InvalidDataException("未识别到专用联调程序 P1，已停止");
        for (int i=0;i<tag.Length;i++)
            if(r[i+2]!=tag[i])throw new InvalidDataException("虚拟实例的联调程序指纹不匹配");
        return r;
    }
    private byte Exchange(int n, byte mask)
    {
        byte hi=(byte)(n>>8),lo=(byte)(n&255);
        var request=new byte[]{0x53,0x31,hi,lo,mask,(byte)(mask^255),hi,lo};
        box.Write(request);
        var wait=Stopwatch.StartNew();
        int stable=-1;
        do
        {
            var r=Read();
            // A repeat read protects against an in-progress image update.
            if(r[10]==hi && r[11]==lo && r[14]==hi && r[15]==lo && r[12]==mask && r[13]<=63)
            {
                if(stable==r[13])return r[13];
                stable=r[13];
            }
            else stable=-1;
            Thread.Sleep(1);
        }while(wait.ElapsedMilliseconds<timeoutMs);
        throw new TimeoutException("联调程序没有确认序号 "+n);
    }
    internal void Begin()
    {
        ready=false;
        // Read the signature before any write. Force a change of state even
        // after an interrupted test that left the mailbox at the reset sequence.
        var r=Read();
        byte challenge=(byte)((r[12]^31)&31);
        if(Exchange(65535,challenge)!=0 || Exchange(0,0)!=0)throw new InvalidDataException("初始化应答异常");
        seq=0;
        ready=true;
    }
    internal byte Step(byte mask)
    {
        if(!ready || seq>=6001 || mask>31 || (seq==0&&mask!=0))throw new InvalidOperationException("无效的仿真扫描");
        ready=false;
        byte result=Exchange(++seq,mask);
        ready=true;
        return result;
    }
}
