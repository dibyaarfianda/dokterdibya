import json,re,sys
R=sys.argv[1]
svg=open('staff/public/images/db-white.svg',encoding='utf8').read()
D=re.search(r'\sd="([^"]+)"',svg,re.S).group(1)
def logo(w,c='#000000'):
    return f'<svg role="img" aria-label="dokterDIBYA" width="{w}" height="{round(w*.692)}" viewBox="0 0 1029.87 712.76" style="display:block;flex:none"><path transform="matrix(0.1,0,0,-0.1,-268,1179.9074)" fill="{c}" d="{D}"></path></svg>'
I=dict(
home='<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
cal='<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
queue='<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
bed='<path d="M3 18v-6h18v6M3 15h18M5 12V7h14v5"/>',
hosp='<rect x="5" y="4" width="14" height="16" rx="1"/><path d="M12 8v5M9.5 10.5h5M10 20v-3h4v3"/>',
up='<path d="M12 16V5M8 9l4-4 4 4M4 16v4h16v-4"/>',
users='<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-4 2.5-6 6-6s6 2 6 6M16 5a3.5 3.5 0 010 6.5M18 14.5c2 .8 3 2.700 3 5.500"/>',
chat='<path d="M4 5h16v11h-9l-5 4v-4H4z"/>',
horn='<path d="M4 10v4h3l9 5V5L7 10zM19 9.500v5"/>',
news='<rect x="4" y="5" width="16" height="14" rx="1.500"/><path d="M8 9h8M8 12.500h8M8 16h5"/>',
baby='<circle cx="12" cy="12" r="8"/><path d="M9 14.500c1.500 2 4.500 2 6 0M9.500 10.500v.01M14.500 10.500v.01"/>',
pill='<rect x="3" y="8.500" width="18" height="7" rx="3.500" transform="rotate(-45 12 12)"/><path d="M9.500 9.500l5 5"/>',
tag='<path d="M4 4h8l8 8-8 8-8-8zM8.500 8.500v.01"/>',
calc='<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8.500 7.500h7M8.500 12h.01M12 12h.01M15.500 12h.01M8.500 16h.01M12 16h.01M15.500 16h.01"/>',
cart='<path d="M3 5h3l2 10h10l2-7H7"/><circle cx="9.500" cy="19" r="1.300"/><circle cx="16.500" cy="19" r="1.300"/>',
wallet='<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M15 12.500h6M3 9h14"/>',
desk='<path d="M3 11h18M5 11v8M19 11v8M8 11V6h8v5"/>',
pulse='<path d="M3 12h4l3-7 4 14 3-7h4"/>',
bell='<path d="M6 16V11a6 6 0 0112 0v5l1.500 2h-15zM10 20.500h4"/>',
search='<circle cx="11" cy="11" r="6"/><path d="M15.500 15.500L20 20"/>',
menu='<path d="M4 7h16M4 12h16M4 17h16"/>',
plus='<path d="M12 5v14M5 12h14"/>',
x='<path d="M6 6l12 12M18 6L6 18"/>',
eye='<path d="M3 12c2.500-4.500 5.500-6 9-6s6.500 1.500 9 6c-2.500 4.500-5.500 6-9 6s-6.500-1.500-9-6z"/><circle cx="12" cy="12" r="2.500"/>',
check='<path d="M5 12.500l4.500 4.500L19 7.500"/>',
warn='<path d="M12 4l9 16H3zM12 10v4.500M12 17.200v.01"/>',
pen='<path d="M5 19l1-4L16 5l3 3L9 18z"/>',
back='<path d="M14 6l-6 6 6 6"/>',
out='<path d="M14 5h5v14h-5M4 12h10M10.500 8.500L14 12l-3.500 3.500"/>')
def ic(n,s=18,c='currentColor',w=1.6):
    return f'<svg aria-hidden="true" width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="{c}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round" style="flex:none;display:block">{I[n]}</svg>'
FONT='<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@400;500;600;700&display=swap">'
FF="font-family:'Hanken Grotesk','Segoe UI',system-ui,sans-serif;color:#000;font-variant-numeric:tabular-nums"
def page(name,title,body,w,h,css=''):
    open(f'{R}/project/{name}.dc.html','w',encoding='utf8').write(f'''<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<title>{title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
{FONT}
<style>
body{{margin:0}}
a{{color:#000;text-decoration:none}}a:hover{{color:#5C5C5C}}
button,input,textarea{{font:inherit;color:inherit}}
:focus-visible{{outline:2px solid #000;outline-offset:2px}}
{css}
</style>
</helmet>
{body}
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":{w},"height":{h}}}}}'>
class Component extends DCLogic {{
renderVals() {{ return {{}}; }}
}}
</script>
</body>
</html>
''')
MUT='color:#5C5C5C'
def btn(t,kind='line',icon='',h=36,extra='',href=None):
    st={'ink':'background:#000;color:#FFF;border:1px solid #000','line':'background:#FFF;color:#000;border:1px solid #C9C9C9','soft':'background:#EFEFEF;color:#000;border:1px solid #EFEFEF','inv':'background:#FFF;color:#000;border:1px solid #FFF','invline':'background:transparent;color:#FFF;border:1px solid #6B6B6B'}[kind]
    s=f'display:inline-flex;align-items:center;justify-content:center;gap:8px;height:{h}px;box-sizing:border-box;padding:0 14px;border-radius:8px;font-size:14px;font-weight:600;white-space:nowrap;cursor:pointer;{st};{extra}'
    i=ic(icon,16) if icon else ''
    return f'<a href="{href}" style="{s}">{i}{t}</a>' if href else f'<button type="button" style="{s}">{i}{t}</button>'
# status: bentuk, bukan warna
def dot(k,s=12,inv=False):
    c='#FFF' if inv else '#000'
    b=f'width:{s}px;height:{s}px;box-sizing:border-box;border-radius:50%;flex:none;'
    return {'now':f'<span style="{b}background:{c}"></span>',
     'ready':f'<span style="{b}border:2px solid {c}"></span>',
     'wait':f'<span style="{b}border:2px dotted #5C5C5C"></span>',
     'done':ic('check',s+3,'#5C5C5C',2.2),
     'off':ic('x',s+2,'#5C5C5C',2)}[k]
def stat(k,t,bold=False):
    c='#000' if k in('now','ready','wait') else '#5C5C5C'
    return f'<span style="display:inline-flex;align-items:center;gap:8px;white-space:nowrap;color:{c};font-weight:{700 if k=="now" else 500}">{dot(k)}{t}</span>'
NAV=[('',[('home','Dashboard','Main')]),
('Klinik &amp; jadwal',[('cal','Klinik Privat','KlinikPrivat'),('queue','Antrian Online',0),('bed','DocBoard',0),('hosp','Rumah Sakit',0),('up','Upload USG',0)]),
('Pasien',[('users','Pasien',1),('chat','Percakapan',1),('horn','Pengumuman',0)]),
('Konten portal',[('news','Konten Portal',0),('baby','Kelahiran',0)]),
('Obat &amp; tarif',[('pill','Obat',1),('tag','Tarif',0),('calc','Estimasi Biaya',0)]),
('Keuangan',[('cart','Penjualan Obat',0),('wallet','Pembayaran di Muka',0)]),
('Tim &amp; sistem',[('desk','Kantor Saya',0),('pulse','Aktivitas',0)])]
def side(active):
    o=f'<aside style="flex:1 1 224px;max-width:100%;box-sizing:border-box;padding:20px 12px;display:flex;flex-direction:column;gap:14px"><div style="padding:0 10px 4px">{logo(62)}</div><nav aria-label="Menu utama" style="display:flex;flex-direction:column;gap:14px">'
    for g,its in NAV:
        o+='<div style="display:flex;flex-direction:column;gap:1px">'+(f'<div style="padding:0 10px 4px;font-size:12px;color:#5C5C5C">{g}</div>' if g else '')
        for i,t,l in its:
            on=t==active
            href=f'{l}.dc.html' if isinstance(l,str) else '#'
            o+=f'<a href="{href}"{" aria-current=page".replace("page",chr(34)+"page"+chr(34)) if on else ""} style="display:flex;align-items:center;gap:11px;height:35px;padding:0 10px;border-radius:8px;font-size:14px;font-weight:{700 if on else 500};background:{"#FFFFFF" if on else "transparent"}">{ic(i,18,w=2 if on else 1.6)}<span style="flex:1">{t}</span>'+('<span role="img" aria-label="Ada yang baru" style="width:7px;height:7px;border-radius:50%;background:#000"></span>' if l==1 else '')+'</a>'
        o+='</div>'
    return o+'</nav></aside>'
def top(title,sub):
    return f'''<header style="display:flex;flex-wrap:wrap;align-items:center;gap:12px 20px;padding:18px 28px">
<div style="flex:1 1 220px"><h1 style="margin:0;font-size:24px;line-height:1.2;font-weight:700;letter-spacing:-.02em">{title}</h1><div style="font-size:14px;{MUT}">{sub}</div></div>
<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">
<span style="font-size:14px;{MUT};padding-right:8px">Kode registrasi <strong style="color:#000;font-size:16px;letter-spacing:.08em">4K7M2P</strong></span>
{btn('Antrian tampil','line','eye')}{btn('Dokter hadir','line','check')}{btn('Istirahat','line')}
<button type="button" aria-label="Notifikasi, 3 baru" style="position:relative;width:36px;height:36px;border:0;border-radius:8px;background:transparent;display:grid;place-items:center;cursor:pointer">{ic('bell',20)}<span style="position:absolute;top:6px;right:7px;width:8px;height:8px;border-radius:50%;background:#000;border:2px solid #FFF"></span></button>
<div style="display:flex;align-items:center;gap:10px"><span aria-hidden="true" style="width:36px;height:36px;border-radius:50%;background:#E3E3E3;display:grid;place-items:center;font-size:13px;font-weight:700">DD</span><div style="line-height:1.25"><div style="font-size:14px;font-weight:600">dr. Dibya</div><div style="font-size:12px;{MUT}">Director</div></div></div>
</div></header>'''
def shell(active,title,sub,inner):
    return f'<div style="{FF};background:#EDEDED;min-height:100vh;display:flex;flex-wrap:wrap;align-items:stretch">{side(active)}<main style="flex:999 1 560px;min-width:0;box-sizing:border-box;margin:8px 8px 8px 0;background:#FFF;border-radius:14px">{top(title,sub)}{inner}</main></div>'
def bahaya(x): return f'<div style="display:flex;align-items:center;gap:5px;font-size:13px;font-weight:700;color:#C8102E;padding-top:2px">{ic("warn",15,w=2.2)}{x[1:]}</div>'
# garis hari
def strip(done,n,labels=True,h=56,light=True):
    o=f'<div role="img" aria-label="{done} pasien selesai, 1 sedang diperiksa, {n-done-1} menunggu" style="display:flex;align-items:flex-end;gap:4px">'
    for k in range(n):
        if k<done: s=f'height:{h*.5:.0f}px;background:#B8B8B8'
        elif k==done: s=f'height:{h}px;background:#000'
        else: s=f'height:{h*.5:.0f}px;background:#FFF;border:1.500px solid #8A8A8A'
        lab=f'<span style="font-size:12px;{"font-weight:700" if k==done else MUT}">{k+1}</span>' if labels else ''
        o+=f'<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:6px"><div style="width:100%;box-sizing:border-box;border-radius:4px;{s}"></div>{lab}</div>'
    return o+'</div>'
H2='margin:0;font-size:17px;font-weight:700;letter-spacing:-.01em'
def row(a,b,c,last=False):
    return f'<div style="display:flex;align-items:center;gap:14px;padding:11px 0;{"" if last else "border-bottom:1px solid #E6E6E6"}">{a}<div style="flex:1;min-width:0">{b}</div>{c}</div>'
def two(t,s,w=600): return f'<div style="font-size:15px;font-weight:{w};line-height:1.35">{t}</div><div style="font-size:13px;line-height:1.4;{MUT}">{s}</div>'
Q=[(7,'Laras Wening','Kontrol kehamilan 31 minggu','18.10'),(8,'Dewi Anjani','USG skrining kelainan janin','18.25'),(9,'Mega Puspita','Haid tidak teratur 3 bulan','18.45'),(10,'Sekar Ayu','Kontrol setelah melahirkan','19.00')]
vis=[0,0,6,11,0,9,12,14,0,8,10,0,13,16,7,0,9,12,0,10,15,18,0,8,11,0,12,14,19,6]
chart='<div role="img" aria-label="Kunjungan per hari selama 30 hari, tertinggi 19" style="display:flex;align-items:flex-end;gap:3px;height:120px;border-bottom:1px solid #000">'+''.join(f'<div style="flex:1;height:{round(v/19*112)}px;background:{"#000" if v==19 else "#B8B8B8"};border-radius:2px 2px 0 0"></div>' for v in vis)+'</div>'
dash=f'''<div style="display:flex;flex-wrap:wrap;gap:36px;padding:10px 28px 36px">
<section style="flex:3 1 480px;min-width:0;display:flex;flex-direction:column;gap:22px">
<div style="background:#000;color:#FFF;border-radius:14px;padding:26px 28px;display:flex;flex-wrap:wrap;gap:20px 32px;align-items:flex-end">
<div style="flex:1 1 260px"><div style="font-size:14px;color:#BDBDBD">Sedang diperiksa, urutan 6</div><div style="font-size:38px;line-height:1.12;font-weight:600;letter-spacing:-.03em;padding:6px 0 8px">Ratna Kusuma</div><div style="font-size:15px;color:#D6D6D6">28 tahun, hamil 24 minggu. Ingin USG skrining.</div></div>
<div style="display:flex;flex-direction:column;align-items:flex-end;gap:14px"><div style="font-size:38px;line-height:1;font-weight:400;letter-spacing:-.03em" aria-label="Lama periksa 8 menit 42 detik">08:42</div>{btn('Buka rekam medis','inv',href='RekamMedis.dc.html')}</div></div>
<div><div style="display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding-bottom:12px"><h2 style="{H2}">Antrian live hari ini</h2><span style="font-size:14px;{MUT}">5 selesai, 8 menunggu</span></div>{strip(5,14)}</div>
<div>{''.join(row(f'<span style="width:26px;font-size:20px;font-weight:600">{n}</span>',two(a,b),f'<span style="font-size:14px;{MUT}">±{t}</span>',i==3) for i,(n,a,b,t) in enumerate(Q))}</div>
<div><div style="display:flex;justify-content:space-between;align-items:baseline;padding-bottom:14px"><h2 style="{H2}">Kunjungan 30 hari</h2><span style="font-size:14px"><strong>{sum(vis)}</strong> <span style="{MUT}">pasien</span></span></div>{chart}<div style="display:flex;justify-content:space-between;font-size:12px;padding-top:6px;{MUT}"><span>28 Nov</span><span>Tertinggi 19, Sab 26 Des</span><span>27 Des</span></div></div>
</section>
<section style="flex:2 1 300px;min-width:0;display:flex;flex-direction:column;gap:30px">
<div style="background:#F3F3F3;border-radius:14px;padding:20px 22px"><h2 style="{H2}">Pengumuman staff</h2><p style="margin:8px 0 10px;font-size:14px;line-height:1.55">Tombol kasir sekarang mengikuti pilihan bayar pasien. Tunggu pasien memilih sebelum menekan Tandai Lunas.</p><a href="#" style="font-size:14px;font-weight:600;text-decoration:underline;text-underline-offset:3px">Baca selengkapnya</a></div>
<div><h2 style="{H2};padding-bottom:4px">Pasien baru</h2>{''.join(row(f'<span aria-hidden="true" style="width:34px;height:34px;border-radius:50%;background:#EDEDED;display:grid;place-items:center;font-size:12px;font-weight:700">{i}</span>',two(a,b),btn('Buka','line',h=32),k==2) for k,(i,a,b) in enumerate([('NP','Nadia Permata','Daftar hari ini, 14.12'),('IS','Intan Safitri','Daftar hari ini, 09.40'),('WA','Wulan Asih','Daftar kemarin, 20.05')]))}</div>
<div><h2 style="{H2};padding-bottom:4px">Janji temu minggu depan</h2>{''.join(row(f'<div style="width:38px;text-align:center;line-height:1.1"><div style="font-size:20px;font-weight:600">{d}</div><div style="font-size:12px;{MUT}">{m}</div></div>',two(a,b),'',k==2) for k,(d,m,a,b) in enumerate([('2','Jan','Klinik Privat, Sabtu','9 pasien terjadwal'),('3','Jan','Klinik Privat, Minggu','12 pasien terjadwal'),('5','Jan','RSIA Melinda','4 pasien terjadwal')]))}</div>
<div><h2 style="{H2};padding-bottom:4px">Aktivitas terbaru</h2>{''.join(row('',f'<div style="font-size:14px;line-height:1.45">{a}</div>',f'<span style="font-size:13px;{MUT}">{t}</span>',k==2) for k,(a,t) in enumerate([('Bidan Sari menyimpan anamnesa Laras Wening','17.52'),('Kasir menandai lunas tagihan Tia Amelia','17.41'),('Bidan Sari mengunggah 6 foto USG','17.30')]))}</div>
</section></div>'''
page('Main','Dashboard staff',shell('Dashboard','Dashboard','Minggu, 27 Desember 2026',dash),1440,950)
# klinik privat
rows=[('16.40',4,'Tia Amelia','','31','Obstetri','Kontrol kehamilan 28 minggu','done','Selesai'),('16.55',5,'Putri Handayani','','26','Reproduksi','Program hamil, sudah 2 tahun menikah','done','Selesai'),('17.10',6,'Ratna Kusuma','Anamnesa terisi','28','Obstetri','Ingin USG skrining kelainan janin','now','Diperiksa'),('17.25',7,'Laras Wening','!Tanda bahaya','33','Obstetri','Kontrol 31 minggu, nyeri kepala berat','ready','Terkonfirmasi'),('17.40',8,'Dewi Anjani','Pasien baru','24','Obstetri','USG skrining kelainan janin','ready','Terkonfirmasi'),('17.55',9,'Mega Puspita','','29','Ginekologi','Haid tidak teratur 3 bulan terakhir','wait','Menunggu konfirmasi'),('18.10',10,'Sekar Ayu','','35','Obstetri','Kontrol setelah melahirkan','ready','Terkonfirmasi'),('19.25',15,'Yuni Astuti','','41','Ginekologi','Nyeri perut bawah sejak seminggu','off','Dibatalkan')]
W=[8,21,7,12,26,14,12]
def tbl(rows):
    o='<div style="overflow-x:auto"><table class="t" style="width:100%;min-width:860px;font-size:14px;border-collapse:separate;border-spacing:0;overflow:clip"><thead><tr>'
    for w,t in zip(W,['Waktu','Nama pasien','Usia','Kategori','Alasan','Status','Aksi']): o+=f'<th scope="col" style="width:{w}%;text-align:left;font-size:13px;font-weight:500;{MUT};padding:10px 12px;border-bottom:1px solid #000">{t}</th>'
    o+='</tr></thead><tbody>'
    for (t,n,a,x,u,k,al,s,sl) in rows:
        now=s=='now'; dim=s in('done','off'); c='#5C5C5C' if dim else '#000'; bg='#F0F0F0' if now else '#FFF'
        td=f'padding:13px 12px;border-bottom:1px solid #E6E6E6;background:{bg};color:{c};vertical-align:middle'
        act=btn('Lanjutkan','ink',h=34,href='RekamMedis.dc.html') if now else (btn('Kirim popup','line',h=34) if s=='wait' else ('<br>' if s=='off' else btn('Buka' if s=='done' else 'Periksa','line',h=34)))
        nm=f'<span style="font-size:15px;font-weight:{500 if dim else 700};{"text-decoration:line-through" if s=="off" else ""}">{a}</span>'+(bahaya(x) if x[:1]=='!' else f'<div style="font-size:13px;font-weight:400;{MUT}">{x}</div>' if x else '')
        o+=f'<tr><td style="{td}"><strong style="font-size:15px;font-weight:600">{t}</strong><div style="font-size:13px;{MUT}">Slot {n}</div></td><th scope="row" style="{td};text-align:left">{nm}</th><td style="{td}">{u} th</td><td style="{td}">{k}</td><td style="{td};line-height:1.4">{al}</td><td style="{td}">{stat(s,sl)}</td><td style="{td}">{act}</td></tr>'
    return o+'</tbody></table></div>'
kp=f'''<div style="padding:8px 28px 36px;display:flex;flex-direction:column;gap:26px">
<div style="display:flex;flex-wrap:wrap;gap:16px 32px;align-items:flex-end"><div style="flex:999 1 420px">{strip(5,14)}</div><div style="display:flex;flex-wrap:wrap;gap:8px;flex:1 0 auto">{btn('Booking walk-in','line','plus')}{btn('Closing klinik','line','calc')}</div></div>
<section><div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;padding-bottom:12px"><h2 style="{H2};flex:1">Sunday Clinic <span style="font-weight:400;{MUT}">14 pasien</span></h2>
<label style="display:flex;align-items:center;gap:8px;height:36px;padding:0 12px;border-radius:8px;background:#F3F3F3;font-size:14px;flex:0 1 260px">{ic('search',16)}<span style="position:absolute;width:1px;height:1px;overflow:hidden">Cari pasien</span><input type="search" placeholder="Cari nama pasien" style="border:0;background:transparent;width:100%;min-width:0;outline-offset:6px"></label></div>{tbl(rows)}</section>
<section><h2 style="{H2};padding-bottom:4px">Walk-in <span style="font-weight:400;{MUT}">1 pasien</span></h2>{row(dot('ready'),two('Fitri Handoko','37 tahun, Ginekologi. Lepas IUD.'),btn('Periksa','line',h=34),True)}</section></div>'''
page('KlinikPrivat','Klinik Privat',shell('Klinik Privat','Klinik Privat','Minggu, 27 Desember 2026',kp),1440,950,'.t tbody tr:last-child>*{border-bottom:0!important}')
# USG
sys.path.insert(0,R+'/..')
from fan import fan
F=fan()
def usg(w,h,id,label='Ilustrasi citra USG janin'):
    return f'<svg role="img" aria-label="{label}" width="100%" height="100%" viewBox="0 40 600 580" preserveAspectRatio="xMidYMid slice" style="display:block;background:#000"><g fill="none" stroke="#FFF" stroke-linecap="round">{F}</g></svg>'
def phone(inner,bg='#FFF'): return f'<div style="{FF};width:390px;height:844px;box-sizing:border-box;position:relative;overflow:hidden;background:{bg}">{inner}</div>'
# rekam medis
def field(l,v,flex='1 1 180px',area=0,note=''):
    st='box-sizing:border-box;width:100%;border:1px solid #B5B5B5;border-radius:8px;background:#FFF;font-size:15px;padding:0 12px;'
    i=re.sub('[^a-z]','',l.lower())
    inp=f'<textarea id="{i}" style="{st}height:{area}px;padding:10px 12px;line-height:1.5;resize:vertical">{v}</textarea>' if area else f'<input id="{i}" value="{v}" style="{st}height:42px">'
    return f'<div style="flex:{flex};min-width:0;display:flex;flex-direction:column;gap:6px"><label for="{i}" style="font-size:14px;font-weight:600">{l}</label>{inp}'+(f'<span style="font-size:13px;{MUT}">{note}</span>' if note else '')+'</div>'
SEC=[('Identitas',''),('Anamnesa','RekamMedis'),('Pemeriksaan Fisik',''),('Pemeriksaan Obstetri',''),('USG','RekamUsg'),('Penunjang',''),('Diagnosis',''),('Planning','RekamPlanning'),('Resume Medis',''),('Tagihan','RekamTagihan')]
def band(right='<div style="font-size:28px;letter-spacing:-.02em;padding-left:10px" aria-label="Lama periksa 8 menit 42 detik">08:42</div>'):
    return f"""<div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;background:#000;color:#FFF;border-radius:14px;padding:20px 24px"><div style="flex:1 1 300px"><div style="font-size:28px;font-weight:600;letter-spacing:-.025em;line-height:1.2">Ratna Kusuma</div><div style="font-size:15px;color:#D6D6D6;padding-top:4px">28 tahun, G2 P1 A0, hamil 24 minggu 0 hari</div></div><div style="display:flex;align-items:center;gap:10px;background:#C8102E;color:#FFF;border-radius:8px;padding:10px 14px;font-size:15px;font-weight:700">{ic('warn',20,w=2)}Alergi amoksisilin</div>{btn('Antrian 8','invline','queue',h=40)}{btn('Riwayat','invline',h=40)}{right}</div>"""
def secnav(active,done=()):
    return '<nav aria-label="Bagian rekam medis" style="display:flex;flex-wrap:wrap;border-bottom:1px solid #C9C9C9">'+''.join(f'<a href="{l+".dc.html" if l else "#"}" style="display:flex;align-items:center;gap:5px;padding:11px 11px;margin-bottom:-1px;font-size:14px;white-space:nowrap;font-weight:{700 if n==active else 500};border-bottom:3px solid {"#000" if n==active else "transparent"}">{n}{ic("check",14,"#5C5C5C",2.4) if n in done and n!=active else ""}</a>' for n,l in SEC)+'</nav>'
def pilih(l,opts,on,flex='1 1 180px',h=42):
    return f'<fieldset style="border:0;margin:0;padding:0;flex:{flex};min-width:0"><legend style="padding:0 0 6px;font-size:14px;font-weight:600">{l}</legend><div style="display:flex;flex-wrap:wrap;gap:3px;background:#EDEDED;border-radius:9px;padding:3px">'+''.join(f'<button type="button" aria-pressed="{"true" if o==on else "false"}" style="flex:1 1 auto;height:{h-6}px;border:0;border-radius:7px;padding:0 10px;font-size:14px;white-space:nowrap;cursor:pointer;font-weight:{700 if o==on else 500};background:{"#FFF" if o==on else "transparent"}">{o}</button>' for o in opts)+'</div></fieldset>'
def ukur(l,v,u,flex='1 1 110px'):
    i='u'+re.sub('[^a-z]','',l.lower())
    return f'<div style="flex:{flex};min-width:0"><label for="{i}" style="display:block;font-size:14px;font-weight:600;padding-bottom:6px">{l}</label><div style="display:flex;align-items:baseline;gap:6px;border:1px solid #B5B5B5;border-radius:8px;padding:7px 12px"><input id="{i}" value="{v}" style="border:0;background:transparent;width:100%;min-width:0;padding:0;font-size:20px;font-weight:600;outline-offset:6px"><span style="font-size:13px;{MUT}">{u}</span></div></div>'
def cek(l,on=True):
    return f'<label style="display:flex;align-items:flex-start;gap:9px;font-size:14px;line-height:1.35;padding:5px 0"><input type="checkbox"{" checked" if on else ""} style="width:18px;height:18px;margin:0;accent-color:#000;flex:none">{l}</label>'
H3='margin:0;font-size:15px;font-weight:700'
rm=f'''<div style="padding:0 28px 36px;display:flex;flex-direction:column;gap:22px">
{band()}
{secnav('Anamnesa',('Identitas','Pemeriksaan Fisik'))}
<div style="display:flex;flex-wrap:wrap;gap:36px"><form style="flex:3 1 460px;min-width:0;display:flex;flex-direction:column;gap:18px">
<div style="font-size:14px;{MUT}">Dicatat oleh sistem berdasarkan pilihan pasien, 26 Desember 2026 19.20</div>
{field('Keluhan Utama','Ingin USG skrining kelainan janin','0 0 auto',68)}
{field('Riwayat Kehamilan Saat Ini','Gerakan janin aktif. Tidak ada perdarahan. Mual sudah berkurang sejak minggu ke-14.','0 0 auto',88)}
<div style="display:flex;flex-wrap:wrap;gap:16px">{field('HPHT','12 Juli 2026')}{field('HPL','18 April 2027')}{field('Usia Kehamilan','24 minggu 0 hari')}</div>
<div style="display:flex;flex-wrap:wrap;gap:16px">{field('Gravida','2','1 1 80px')}{field('Para','1','1 1 80px')}{field('Abortus','0','1 1 80px')}{field('Anak Hidup','1','1 1 80px')}</div>
<div style="display:flex;flex-wrap:wrap;gap:16px">{field('Alergi Obat','Amoksisilin')}{field('Alergi Makanan','Tidak ada')}{field('Alergi Lingkungan','Tidak ada')}</div>
<div style="display:flex;gap:8px;padding-top:4px">{btn('Simpan anamnesa','ink',h=42)}{btn('Batalkan','line',h=42)}</div></form>
<div style="flex:2 1 280px;min-width:0;display:flex;flex-direction:column;gap:26px"><div><h2 style="{H2};padding-bottom:12px">USG terakhir</h2><div style="aspect-ratio:4/3;overflow:hidden;border-radius:12px;background:#000">{usg(0,0,'a')}</div><div style="display:flex;justify-content:space-between;font-size:14px;padding-top:8px"><span>29 November 2026</span><span style="{MUT}">20 minggu 0 hari</span></div></div>
<div><h2 style="{H2};padding-bottom:4px">Riwayat kehamilan sebelumnya</h2>{row('<span style="font-size:20px;font-weight:600;width:20px">1</span>',two('Lahir normal, 39 minggu','Maret 2024, perempuan 3.150 g'),'',True)}</div>
<div><h2 style="{H2};padding-bottom:4px">Pasien berikutnya</h2>{row('<span style="font-size:20px;font-weight:600;width:20px">7</span>',two('Laras Wening','Kontrol kehamilan 31 minggu'),f'<span style="font-size:14px;{MUT}">±18.10</span>',True)}</div></div></div></div>'''
page('RekamMedis','Rekam medis pasien',shell('Klinik Privat','Rekam medis','DRD1902, kunjungan 27 Desember 2026',rm),1440,950)

GR=[('Kepala dan otak',['Simetris hemisfer, Falx cerebri jelas','Ventrikel lateral, Atrium &lt; 10 mm','Cavum septum pellucidum']),('Muka dan leher',['Profil muka normal','Tulang hidung tampak, ukuran normal','Garis bibir atas menyambung']),('Jantung dan rongga dada',['Gambaran jelas 4-chamber view','Jantung di sebelah kiri','Apex jantung kearah kiri (~45°)','Besar jantung &lt;1/3 area dada']),('Tulang belakang',['Tidak tampak kelainan vertebra','Garis kulit tampak baik']),('Anggota gerak',['Alat gerak kiri kanan atas normal','Alat gerak kiri kanan bawah normal']),('Rongga perut',['Lambung di sebelah kiri','Posisi liver dan echogenocity normal','Terlihat ginjal kiri dan kanan','Kandung kemih terisi','Insersi tali pusat baik','Dinding perut tidak tampak defek'])]
def blok(n): g,x=GR[n]; return f'<div style="display:flex;flex-direction:column"><h3 style="{H3};padding-bottom:4px">{g}</h3>'+''.join(cek(i) for i in x)+'</div>'
TR=['Trimester 1','Trimester 2','Skrining Kongenital','Trimester 3']
us=f"""<div style="padding:0 28px 32px;display:flex;flex-direction:column;gap:20px">{band()}{secnav('USG',('Identitas','Anamnesa','Pemeriksaan Fisik','Pemeriksaan Obstetri'))}
<div style="display:flex;flex-wrap:wrap;gap:36px"><div style="flex:3 1 500px;min-width:0;display:flex;flex-direction:column;gap:18px">{pilih('Jenis pemeriksaan',TR,'Skrining Kongenital','0 0 auto')}
<div style="display:flex;flex-wrap:wrap;gap:16px">{pilih('Jumlah Janin',['Tunggal','Multipel'],'Tunggal')}{pilih('Jenis Kelamin',['Laki-laki','Perempuan','Tidak tampak'],'Perempuan','2 1 280px')}</div>
<div style="display:flex;flex-wrap:wrap;gap:16px">{pilih('Letak Janin',['Membujur','Melintang','Oblique'],'Membujur')}{pilih('Presentasi Janin',['Kepala','Bokong','Bahu/Punggung'],'Kepala')}</div>
<div style="display:flex;flex-wrap:wrap;gap:12px">{ukur('BPD','24,1','minggu')}{ukur('AC','23,9','minggu')}{ukur('FL','24,0','minggu')}{ukur('DJJ','148','x/menit')}{ukur('EFW','640','gram')}</div>
<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;border-top:1px solid #000;padding-top:14px"><h2 style="{H2}">Checklist skrining <span style="font-weight:400;{MUT}">20 dari 20</span></h2>{cek('Pilih semua')}</div>
<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(190px,100%),1fr));gap:18px 20px">{blok(0)}{blok(1)}{blok(2)}{blok(3)}{blok(4)}{blok(5)}</div></div>
<div style="flex:2 1 280px;min-width:0;display:flex;flex-direction:column;gap:20px"><div><div style="display:flex;align-items:center;justify-content:space-between;padding-bottom:12px"><h2 style="{H2}">Foto USG <span style="font-weight:400;{MUT}">6 foto</span></h2>{btn('Baca dari foto','line',h=34)}</div><div style="aspect-ratio:4/3;overflow:hidden;border-radius:12px;background:#000">{usg(0,0,'u')}</div><div style="display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;padding-top:6px">{''.join('<div data-picture-slot style="width:100%;aspect-ratio:1/1;border-radius:8px;background:#2B2B2B;color:#FFF;display:grid;place-items:center;font-size:13px">'+str(k)+'</div>' for k in range(2,7))}</div></div>
{btn('Tambah foto','line','up',h=42)}
<fieldset style="border:0;margin:0;padding:16px 18px;border-radius:12px;background:#F3F3F3"><legend style="float:left;width:100%;padding:0 0 6px;font-size:15px;font-weight:700">Kesimpulan</legend><div style="clear:both">{cek('Tidak ditemukan kelainan')}{cek('Kecurigaan kelainan',False)}</div></fieldset>
{btn('Simpan USG','ink',h=46,extra='font-size:15px')}</div></div></div>"""
page('RekamUsg','Rekam medis, USG',shell('Klinik Privat','Rekam medis','DRD1902, kunjungan 27 Desember 2026',us),1440,1120)
def tb(heads,rows,foot,widths):
    al=lambda k:'right' if k>=len(heads)-2 else 'left'
    o=f'<div style="overflow-x:auto"><table class="t" style="width:100%;min-width:520px;font-size:15px;border-collapse:separate;border-spacing:0;overflow:clip"><thead><tr>'+''.join(f'<th scope="col" style="width:{w}%;text-align:{al(k)};font-size:13px;font-weight:500;{MUT};padding:8px 0;border-bottom:1px solid #000">{h}</th>' for k,(h,w) in enumerate(zip(heads,widths)))+'</tr></thead><tbody>'
    for rw in rows: o+='<tr>'+''.join((f'<th scope="row" style="text-align:left;font-weight:600;padding:12px 8px 12px 0;border-bottom:1px solid #E6E6E6">{c}</th>' if k==0 else f'<td style="text-align:{al(k)};padding:12px 0;border-bottom:1px solid #E6E6E6">{c}</td>') for k,c in enumerate(rw))+'</tr>'
    o+='</tbody>'
    if foot: o+='<tfoot><tr>'+''.join(f'<td style="text-align:{al(k)};padding:14px 0 0;font-weight:700;font-size:{20 if k==len(foot)-1 else 15}px">{c}</td>' for k,c in enumerate(foot))+'</tr></tfoot>'
    return o+'</table></div>'
sub=lambda a,b:f'{a}<div style="font-size:13px;font-weight:400;{MUT}">{b}</div>'
hapus=lambda n:f'<button type="button" aria-label="Hapus {n}" style="width:36px;height:36px;border:0;background:transparent;display:grid;place-items:center;cursor:pointer">{ic("x",17,"#5C5C5C")}</button>'
def item(a,b,n): return row('',two(a,b),f'<span style="font-size:15px">{n}</span>'+hapus(a))
pl=f"""<div style="padding:0 28px 32px;display:flex;flex-direction:column;gap:22px">{band()}{secnav('Planning',('Identitas','Anamnesa','Pemeriksaan Fisik','Pemeriksaan Obstetri','USG','Diagnosis'))}
<div style="display:flex;flex-wrap:wrap;gap:44px"><section style="flex:1 1 420px;min-width:0;display:flex;flex-direction:column;gap:10px"><div style="display:flex;align-items:center;justify-content:space-between"><h2 style="{H2}">Tarif</h2>{btn('Input tarif','line','plus',h=36)}</div><div style="display:flex;flex-wrap:wrap;gap:6px">{''.join(btn(x,'ink' if x=='zz' else 'soft',h=34) for x in ['USG 2D','USG TVS','USG 4D','USG Skrining'])}</div><div>{item('USG Kelainan Janin','21-26 minggu','1')}{item('Konsultasi','Klinik Privat','1')}</div>
<div style="display:flex;align-items:center;justify-content:space-between;padding-top:22px"><h2 style="{H2}">Terapi</h2><div style="display:flex;gap:6px">{btn('Template obat','line',h=36)}{btn('Input terapi','line','plus',h=36)}</div></div><div>{item('Kalsium laktat','1 x 1 tablet, sesudah makan siang','30 tablet')}{item('Tablet tambah darah','1 x 1 tablet, malam sebelum tidur','30 tablet')}</div></section>
<section style="flex:1 1 420px;min-width:0;display:flex;flex-direction:column;gap:22px">{field('Rencana','Kontrol rutin. Pantau tekanan darah. Kembali segera bila ada perdarahan, nyeri kepala berat, atau gerakan janin berkurang.','0 0 auto',128)}
<div>{pilih('Kontrol berikutnya',['1 mgg','2 mgg','1 bln','3 bln','6 bln','Pilih tanggal','Tidak perlu'],'1 bln','0 0 auto')}<div style="font-size:26px;font-weight:600;letter-spacing:-.025em;padding-top:14px">27 Januari 2027</div><div style="font-size:14px;{MUT}">Perkiraan tanggal kontrol, usia kehamilan 28 minggu 3 hari</div></div>
<div style="display:flex;flex-wrap:wrap;gap:8px">{btn('Simpan planning','ink',h=46,extra='font-size:15px;flex:1 1 200px')}{btn('Masukkan ke DocBoard','line','cal',h=46)}</div></section></div></div>"""
page('RekamPlanning','Rekam medis, planning',shell('Klinik Privat','Rekam medis','DRD1902, kunjungan 27 Desember 2026',pl),1440,950)
BL=[('USG Kelainan Janin','Tarif','1','Rp350.000','Rp350.000'),('Konsultasi','Tarif','1','Rp150.000','Rp150.000'),('Administrasi','Tarif','1','Rp10.000','Rp10.000'),(sub('Kalsium laktat','1 x 1 tablet'),'Obat','30','Rp1.000','Rp30.000'),(sub('Tablet tambah darah','1 x 1 tablet'),'Obat','30','Rp1.000','Rp30.000')]
def baris(a,b,bold=False): return f'<div style="display:flex;justify-content:space-between;gap:12px;font-size:15px;{"font-weight:700" if bold else ""}"><span>{a}</span><span>{b}</span></div>'
langkah=lambda k,a,b:f'<div style="display:flex;gap:12px;padding:9px 0"><span style="display:flex;justify-content:center;width:15px;flex:none;padding-top:4px">{dot(k)}</span>{"<div>"+two(a,b)+"</div>"}</div>'
bayar=lambda h:f"""<div style="background:#F3F3F3;border-radius:14px;padding:22px 24px;display:flex;flex-direction:column;gap:14px"><div style="display:flex;justify-content:space-between;align-items:center"><h2 style="{H2}">Sisa dibayar</h2>{stat('ready','Dikonfirmasi')}</div><div style="font-size:44px;font-weight:600;letter-spacing:-.04em;line-height:1">Rp470.000</div><div style="display:flex;flex-direction:column;gap:6px;border-top:1px solid #D0D0D0;padding-top:12px">{baris('Total tagihan','Rp570.000')}{baris('Dari saldo pasien','- Rp100.000')}</div>{btn('Tandai Lunas (sisa Rp470.000)','ink',h=h,extra='font-size:15px')}<div style="font-size:14px;line-height:1.45;{MUT}">Pasien memilih bayar tunai di kasir: Saldo Rp100.000 + Tunai Rp470.000.</div></div>"""
tg=f"""<div style="padding:0 28px 32px;display:flex;flex-direction:column;gap:22px">{band('')}{secnav('Tagihan',('Identitas','Anamnesa','Pemeriksaan Fisik','Pemeriksaan Obstetri','USG','Diagnosis','Planning','Resume Medis'))}
<div style="display:flex;flex-wrap:wrap;gap:44px"><section style="flex:3 1 500px;min-width:0;display:flex;flex-direction:column;gap:26px"><div><h2 style="{H2};padding-bottom:6px">Rincian tagihan</h2>{tb(['Deskripsi','Kategori','Qty','Harga satuan','Subtotal'],BL,['Total','<br>','<br>','<br>','Rp570.000'],[38,14,8,20,20])}</div>
<div style="border-top:1px solid #C9C9C9;padding-top:16px;display:flex;flex-wrap:wrap;align-items:center;gap:12px"><div style="flex:1 1 220px">{two('Tagihan tambahan','Belum ada tagihan tambahan untuk kunjungan ini.',700)}</div>{btn('Tambah tagihan','line','plus',h=40)}</div></section>
<section style="flex:2 1 320px;min-width:0;display:flex;flex-direction:column;gap:18px">{bayar(48)}<div style="display:flex;gap:8px">{btn('Cetak etiket','line',h=42,extra='flex:1')}{btn('Cetak invoice','line',h=42,extra='flex:1')}</div><div>{langkah('done','Tagihan dikonfirmasi','18.21, terkirim ke portal pasien')}{langkah('done','Pasien memilih tunai di kasir','18.24')}{langkah('now','Kasir menerima pembayaran','Menunggu Tandai Lunas')}</div><div>{btn('Batalkan invoice','line',h=40)}</div></section></div></div>"""
page('RekamTagihan','Rekam medis, tagihan',shell('Klinik Privat','Rekam medis','DRD1902, kunjungan 27 Desember 2026',tg),1440,950)
def phead(active,time='08:42'):
    ns=[('Obstetri',''),('USG','PwaUsg'),('Penunjang',''),('Diagnosis',''),('Planning','')] if active=='USG' else [('Diagnosis',''),('Planning',''),('Resume Medis',''),('Tagihan','PwaTagihan')]
    return f"""<div style="background:#000;color:#FFF;padding:52px 20px 14px"><div style="display:flex;align-items:center;gap:4px"><a href="PwaJanjiTemu.dc.html" aria-label="Kembali" style="width:44px;height:44px;margin-left:-14px;display:grid;place-items:center;color:#FFF">{ic('back',24)}</a><span style="flex:1;font-size:20px;font-weight:600;letter-spacing:-.02em">Ratna Kusuma</span><span style="font-size:20px">{time}</span></div><div style="display:flex;align-items:center;gap:10px;background:#C8102E;border-radius:10px;padding:9px 14px;margin-top:4px;font-size:15px;font-weight:700">{ic('warn',19,w=2)}Alergi amoksisilin</div></div><nav aria-label="Bagian rekam medis" style="display:flex;padding:0 8px;border-bottom:1px solid #C9C9C9">"""+''.join(f'<a href="{l+".dc.html" if l else "#"}" style="flex:1 1 auto;white-space:nowrap;text-align:center;padding:14px 4px;margin-bottom:-1px;font-size:14px;font-weight:{700 if n==active else 500};border-bottom:3px solid {"#000" if n==active else "transparent"}">{n}</a>' for n,l in ns)+'</nav>'
def pfoot(t): return f'<div style="position:absolute;left:0;right:0;bottom:0;background:#FFF;border-top:1px solid #DADADA;padding:12px 20px 34px;display:flex">{btn(t,"ink",h=50,extra="flex:1;font-size:16px;border-radius:10px")}</div>'
page('PwaUsg','PWA rekam medis USG',phone(phead('USG')+f"""<div style="padding:14px 20px;display:flex;flex-direction:column;gap:14px"><div style="height:176px;overflow:hidden;border-radius:12px">{usg(0,0,'p')}</div>{pilih('Jenis pemeriksaan',['Tri 1','Tri 2','Skrining','Tri 3'],'Skrining','0 0 auto',48)}<div style="display:flex;gap:10px">{ukur('BPD','24,1','mgg','1 1 0')}{ukur('AC','23,9','mgg','1 1 0')}{ukur('FL','24,0','mgg','1 1 0')}</div><div style="display:flex;gap:10px">{ukur('DJJ','148','x/menit','1 1 0')}{ukur('EFW','640','gram','1 1 0')}</div>{row('',two('Checklist skrining','20 dari 20 normal'),ic('check',20),True)}</div>"""+pfoot('Simpan USG')),390,844)
page('PwaTagihan','PWA rekam medis tagihan',phone(phead('Tagihan','')+f"""<div style="padding:16px 20px;display:flex;flex-direction:column;gap:14px"><div style="display:flex;justify-content:space-between;align-items:center;font-size:15px"><span style="font-weight:700">Sisa dibayar</span>{stat('ready','Dikonfirmasi')}</div><div style="font-size:46px;font-weight:600;letter-spacing:-.04em;line-height:1">Rp470.000</div><div style="font-size:14px;line-height:1.45;{MUT}">Pasien memilih tunai di kasir. Saldo Rp100.000 sudah dipotong.</div><div style="display:flex;flex-direction:column;gap:11px;border-top:1px solid #000;padding-top:14px">{baris('USG Kelainan Janin','Rp350.000')}{baris('Konsultasi','Rp150.000')}{baris('Administrasi','Rp10.000')}{baris('Kalsium laktat, 30','Rp30.000')}{baris('Tablet tambah darah, 30','Rp30.000')}</div><div style="display:flex;flex-direction:column;gap:11px;border-top:1px solid #C9C9C9;padding-top:14px">{baris('Total','Rp570.000',True)}{baris('Dari saldo pasien','- Rp100.000')}</div><div style="display:flex;gap:8px">{btn('Cetak etiket','line',h=46,extra='flex:1')}{btn('Cetak invoice','line',h=46,extra='flex:1')}</div></div>"""+pfoot('Tandai Lunas (sisa Rp470.000)')),390,844)
# login
def lf(h=48):
    s=f'box-sizing:border-box;width:100%;height:{h}px;border:1px solid #8A8A8A;border-radius:10px;padding:0 14px;font-size:16px;background:#FFF'
    return f'''<form style="display:flex;flex-direction:column;gap:18px"><div style="display:flex;flex-direction:column;gap:6px"><label for="email" style="font-size:14px;font-weight:600">Email</label><input id="email" type="email" placeholder="nama@email.com" style="{s}"></div>
<div style="display:flex;flex-direction:column;gap:6px"><label for="pw" style="font-size:14px;font-weight:600">Password</label><div style="position:relative"><input id="pw" type="password" placeholder="Masukkan password" style="{s}"><button type="button" aria-label="Tampilkan password" style="position:absolute;right:2px;top:2px;width:44px;height:44px;border:0;background:transparent;display:grid;place-items:center">{ic('eye',20)}</button></div></div>
<label style="display:flex;align-items:center;gap:10px;font-size:15px;min-height:28px"><input type="checkbox" checked style="width:20px;height:20px;accent-color:#000;margin:0">Ingat saya</label>
<a href="DEST" style="display:flex;align-items:center;justify-content:center;height:{h+2}px;border-radius:10px;background:#000;color:#FFF;font-size:16px;font-weight:600">Masuk</a></form>'''
login=f'''<div style="{FF};min-height:100vh;display:flex;flex-wrap:wrap;background:#FFF"><div style="flex:3 1 420px;min-height:300px;background:#000;position:relative;overflow:hidden"><div style="position:absolute;inset:0">{usg(0,0,'l')}</div><div style="position:absolute;left:36px;top:36px">{logo(92,'#FFF')}</div></div>
<div style="flex:2 1 340px;box-sizing:border-box;padding:48px;display:flex;flex-direction:column;justify-content:center"><div style="width:100%;max-width:380px;margin:0 auto;display:flex;flex-direction:column;gap:28px"><div><h1 style="margin:0 0 6px;font-size:36px;font-weight:600;letter-spacing:-.03em;line-height:1.1">Masuk ke panel staff</h1><p style="margin:0;font-size:15px;{MUT}">Khusus staff. Alamat IP Anda tercatat pada sistem.</p></div>{lf().replace('DEST','Main.dc.html')}</div></div></div>'''
page('Masuk','Masuk staff',login,1440,900)
# ---- PWA
def bar(active):
    o='<nav aria-label="Navigasi bawah" style="position:absolute;left:0;right:0;bottom:0;background:#FFF;border-top:1px solid #DADADA;display:flex;padding:8px 6px 26px">'
    for i,t,l in [('home','Dashboard','PwaDashboard'),('cal','Janji Temu','PwaJanjiTemu'),('bed','DocBoard',''),('users','Pasien',''),('chat','Tanya',''),('menu','Lainnya','PwaLainnya')]:
        on=t==active
        o+=f'<a href="{l+".dc.html" if l else "#"}" style="flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;min-height:48px;justify-content:center;font-size:11px;font-weight:{700 if on else 500};color:{"#000" if on else "#5C5C5C"}"><span style="width:44px;height:28px;border-radius:14px;display:grid;place-items:center;{"background:#000;color:#FFF" if on else ""}">{ic(i,20,w=1.8)}</span>{t}</a>'
    return o+'</nav>'
def mtop(t,s): return f'<header style="display:flex;align-items:center;gap:4px;padding:56px 12px 12px 20px"><div style="flex:1"><h1 style="margin:0;font-size:26px;font-weight:700;letter-spacing:-.025em;line-height:1.2">{t}</h1><div style="font-size:14px;{MUT}">{s}</div></div><button type="button" aria-label="Notifikasi, 3 baru" style="position:relative;width:44px;height:44px;border:0;background:transparent;display:grid;place-items:center">{ic("bell",22)}<span style="position:absolute;top:9px;right:10px;width:9px;height:9px;border-radius:50%;background:#000;border:2px solid #FFF"></span></button><span aria-hidden="true" style="width:36px;height:36px;border-radius:50%;background:#E3E3E3;display:grid;place-items:center;font-size:13px;font-weight:700">DD</span></header>'
page('PwaPembuka','PWA pembuka',phone(f'<div style="position:absolute;inset:0;display:grid;place-items:center">{logo(150,"#FFF")}</div>','#000'),390,844)
page('PwaMasuk','PWA masuk',phone(f'<div style="height:330px;background:#000;position:relative;overflow:hidden"><div style="position:absolute;inset:0">{usg(0,0,"m")}</div><div style="position:absolute;left:20px;top:52px">{logo(50,"#FFF")}</div></div><div style="padding:28px 24px;display:flex;flex-direction:column;gap:22px"><div><h1 style="margin:0 0 4px;font-size:28px;font-weight:600;letter-spacing:-.03em;line-height:1.15">Masuk ke panel staff</h1><p style="margin:0;font-size:14px;{MUT}">Khusus staff. Alamat IP Anda tercatat.</p></div>{lf().replace("DEST","PwaDashboard.dc.html")}</div>'),390,844)
page('PwaDashboard','PWA dashboard',phone(mtop('Dashboard','Minggu, 27 Desember')+f'''<div style="padding:4px 16px 0;display:flex;flex-direction:column;gap:20px"><a href="PwaRekamMedis.dc.html" style="background:#000;color:#FFF;border-radius:16px;padding:20px;display:block"><div style="display:flex;justify-content:space-between;font-size:14px;color:#BDBDBD"><span>Sedang diperiksa, urutan 6</span><span style="color:#FFF;font-size:16px">08:42</span></div><div style="font-size:32px;font-weight:600;letter-spacing:-.03em;line-height:1.15;padding:10px 0 6px">Ratna Kusuma</div><div style="font-size:15px;color:#D6D6D6;line-height:1.4">28 tahun, hamil 24 minggu</div></a>
<div style="padding:0 4px"><div style="display:flex;justify-content:space-between;align-items:baseline;padding-bottom:12px"><h2 style="{H2}">Antrian live</h2><span style="font-size:14px;{MUT}">8 menunggu</span></div>{strip(5,14,True,48)}</div>
<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">{''.join(btn(t,'line',i,48,'padding:0 6px;font-size:13px;gap:6px') for t,i in [('Antrian','eye'),('Hadir','check'),('Istirahat','')])}</div>
<div style="padding:0 4px">{''.join(row(f'<span style="width:24px;font-size:20px;font-weight:600">{n}</span>',two(a,b),f'<span style="font-size:14px;{MUT}">±{t}</span>',i==3) for i,(n,a,b,t) in enumerate(Q))}</div></div>'''+bar('Dashboard')),390,844)
def mrow(t,n,a,x,u,k,al,s,sl):
    now=s=='now';dim=s in('done','off')
    act=btn('Lanjutkan','ink',h=44,href='PwaRekamMedis.dc.html') if now else btn('Popup' if s=='wait' else 'Buka' if s=='done' else 'Periksa','line',h=44)
    return f'<div style="display:flex;gap:12px;align-items:center;padding:13px 20px;border-bottom:1px solid #E6E6E6;background:{"#F0F0F0" if now else "#FFF"}"><div style="width:46px;font-size:15px;font-weight:600;{MUT if dim else ""}">{t}</div><div style="flex:1;min-width:0"><div style="font-size:16px;font-weight:{500 if dim else 700};line-height:1.3;{MUT if dim else ""}">{a}</div><div style="font-size:13px;line-height:1.4;{MUT}">{al}</div>{bahaya(x) if x[:1]=="!" else ""}<div style="font-size:13px;padding-top:4px">{stat(s,sl)}</div></div>{act}</div>'
page('PwaJanjiTemu','PWA janji temu',phone(mtop('Janji temu','Minggu, 27 Desember')+f'<div style="padding:2px 20px 14px;display:flex;gap:8px">{btn("Sunday Clinic","ink",h=44)}{btn("Sabtu","soft",h=44)}{btn("Walk-in","soft",h=44)}</div>'+''.join(mrow(*r) for r in rows[1:7])+bar('Janji Temu')),390,844)
page('PwaRekamMedis','PWA rekam medis',phone(f'''<div style="background:#000;color:#FFF;padding:52px 20px 18px"><div style="display:flex;align-items:center;gap:4px"><a href="PwaJanjiTemu.dc.html" aria-label="Kembali" style="width:44px;height:44px;margin-left:-14px;display:grid;place-items:center;color:#FFF">{ic('back',24)}</a><span style="flex:1;font-size:14px;color:#BDBDBD">DRD1902</span><span style="font-size:20px">08:42</span></div><div style="font-size:28px;font-weight:600;letter-spacing:-.025em;line-height:1.2">Ratna Kusuma</div><div style="font-size:15px;color:#D6D6D6;padding:3px 0 14px">28 tahun, G2 P1 A0, 24 minggu 0 hari</div><div style="display:flex;align-items:center;gap:10px;background:#C8102E;color:#FFF;border-radius:10px;padding:11px 14px;font-size:15px;font-weight:700">{ic('warn',20,w=2)}Alergi amoksisilin</div></div>
<nav aria-label="Bagian rekam medis" style="display:flex;padding:0 8px;border-bottom:1px solid #C9C9C9;overflow:hidden">{''.join(f'<a href="#" style="padding:14px 12px;margin-bottom:-1px;font-size:15px;white-space:nowrap;font-weight:{700 if i==0 else 500};border-bottom:3px solid {"#000" if i==0 else "transparent"}">{t}</a>' for i,t in enumerate(['Anamnesa','Fisik','Obstetri','USG','Penunjang']))}</nav>
<div style="padding:18px 20px;display:flex;flex-direction:column;gap:16px">{field('Keluhan Utama','Ingin USG skrining kelainan janin','0 0 auto',68)}{field('Riwayat Kehamilan Saat Ini','Gerakan janin aktif. Tidak ada perdarahan.','0 0 auto',68)}<div style="display:flex;gap:12px">{field('HPHT','12 Juli 2026','1 1 0')}{field('HPL','18 April 2027','1 1 0')}</div><div style="display:flex;gap:12px">{field('Gravida','2','1 1 0')}{field('Para','1','1 1 0')}{field('Abortus','0','1 1 0')}</div></div>
<div style="position:absolute;left:0;right:0;bottom:0;background:#FFF;border-top:1px solid #DADADA;padding:12px 20px 34px;display:flex">{btn('Simpan anamnesa','ink',h=50,extra='flex:1;font-size:16px;border-radius:10px')}</div>'''),390,844)
grp=[('Klinik &amp; jadwal',[('queue','Antrian Online',0),('hosp','Rumah Sakit',0),('up','Upload USG',0)]),('Obat &amp; tarif',[('pill','Obat',1),('tag','Tarif',0),('calc','Estimasi',0)]),('Percakapan &amp; konten',[('horn','Pengumuman',0),('news','Konten Portal',0),('baby','Kelahiran',0)]),('Keuangan &amp; tim',[('cart','Penjualan',0),('wallet','Bayar di Muka',1),('desk','Kantor Saya',0)])]
page('PwaLainnya','PWA menu lainnya',phone(f'<header style="display:flex;align-items:center;padding:56px 12px 8px 20px"><h1 style="margin:0;flex:1;font-size:26px;font-weight:700;letter-spacing:-.025em">Menu lainnya</h1><a href="PwaDashboard.dc.html" aria-label="Tutup menu" style="width:44px;height:44px;display:grid;place-items:center">{ic("x",24)}</a></header><div style="padding:6px 20px;display:flex;flex-direction:column;gap:18px">'+''.join(f'<section><h2 style="margin:0 0 8px;font-size:14px;font-weight:500;{MUT}">{g}</h2><div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">'+''.join(f'<a href="#" style="position:relative;background:#F3F3F3;border-radius:12px;height:88px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:9px;font-size:13px;font-weight:600;text-align:center">{ic(i,23)}{t}'+('<span role="img" aria-label="Ada yang baru" style="position:absolute;top:10px;right:10px;width:9px;height:9px;border-radius:50%;background:#000"></span>' if n else '')+'</a>' for i,t,n in its)+'</div></section>' for g,its in grp)+'</div>'+bar('Lainnya')),390,844)
# gaya
sw=[('#000000','Hitam','Sekarang, tombol utama'),('#5C5C5C','Abu teks','Keterangan'),('#B8B8B8','Abu selesai','Yang sudah lewat'),('#EDEDED','Abu latar','Bingkai panel'),('#F3F3F3','Abu bidang','Kelompok isi'),('#FFFFFF','Putih','Permukaan kerja'),('#C8102E','Merah medis','Hanya alergi dan tanda bahaya')]
def icon(s,r,dark=True): return f'<div style="width:{s}px;height:{s}px;border-radius:{r};background:{"#000" if dark else "#FFF"};{"" if dark else "border:1px solid #C9C9C9;box-sizing:border-box;"}display:grid;place-items:center;flex:none">{logo(round(s*.56),"#FFF" if dark else "#000")}</div>'
gaya=f'''<div style="{FF};width:1440px;height:730px;box-sizing:border-box;background:#FFF;padding:56px;display:grid;grid-template-columns:minmax(0,5fr) minmax(0,4fr) minmax(0,4fr);gap:56px">
<section style="display:flex;flex-direction:column;gap:28px"><h1 style="margin:0;font-size:64px;line-height:1;font-weight:600;letter-spacing:-.045em">Hitam berarti sekarang</h1><p style="margin:0;font-size:17px;line-height:1.55;max-width:44ch">Pasien di ruang periksa dan tombol utama memakai hitam penuh. Yang lain cukup putih, abu, dan garis tipis. Merah hanya untuk peringatan medis.</p>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:18px 12px">{''.join(f'<div><div style="height:78px;border-radius:10px;background:{h};{"border:1px solid #C9C9C9;box-sizing:border-box" if h=="#FFFFFF" else ""}"></div><div style="font-size:15px;font-weight:600;padding-top:8px">{n}</div><div style="font-size:13px;line-height:1.4;{MUT}">{h}<br>{d}</div></div>' for h,n,d in sw)}</div></section>
<section style="display:flex;flex-direction:column;gap:30px"><div><h2 style="{H2};padding-bottom:12px">Hanken Grotesk</h2><div style="font-size:44px;font-weight:600;letter-spacing:-.03em;line-height:1.1">Ratna Kusuma</div><div style="font-size:24px;font-weight:700;letter-spacing:-.02em;padding-top:10px">Klinik Privat</div><div style="font-size:15px;line-height:1.55;padding-top:8px">Kontrol kehamilan 31 minggu, kaki bengkak sejak tiga hari.</div><div style="font-size:13px;{MUT};padding-top:6px">Slot 7, dicatat 17.52</div></div>
<div style="display:flex;flex-direction:column;gap:14px;font-size:16px"><h2 style="{H2}">Status dibaca dari bentuk</h2>{stat('now','Diperiksa')}{stat('ready','Terkonfirmasi')}{stat('wait','Menunggu konfirmasi')}{stat('done','Selesai')}{stat('off','Dibatalkan')}</div>
<div style="display:flex;flex-direction:column;gap:12px;align-items:flex-start"><h2 style="{H2}">Peringatan medis</h2><div style="display:flex;align-items:center;gap:10px;background:#C8102E;color:#FFF;border-radius:8px;padding:12px 16px;font-size:15px;font-weight:700">{ic('warn',20,w=2)}Alergi amoksisilin</div>{bahaya('!Tanda bahaya')}</div></section>
<section style="display:flex;flex-direction:column;gap:30px"><div style="display:flex;flex-direction:column;gap:12px"><h2 style="{H2}">Tombol</h2><div style="display:flex;flex-wrap:wrap;gap:8px">{btn('Lanjutkan','ink',h=42)}{btn('Periksa','line',h=42)}{btn('Walk-in','soft',h=42)}</div></div>
<div style="display:flex;flex-direction:column;gap:14px"><h2 style="{H2}">Ikon aplikasi DB Staff</h2><div style="display:flex;align-items:flex-end;gap:20px">{icon(144,'32px')}{icon(96,'50%')}{icon(60,'14px',False)}</div></div>
<div style="display:flex;flex-direction:column;gap:14px"><h2 style="{H2}">Garis hari</h2>{strip(5,14,True,56)}<p style="margin:0;font-size:14px;line-height:1.5;{MUT}">Satu balok untuk satu pasien. Abu selesai, hitam diperiksa, kosong menunggu.</p></div></section></div>'''
page('Gaya','Dasar gaya',gaya,1440,730)
b={}
def put(n,t,x,y,w,h,**k): b[n+'.dc.html']=dict(x=x,y=y,w=w,h=h,title=t,**k)
P=dict(expand='fill',is_interactive=True)
put('Main','Dashboard',0,0,1440,950,**P);put('KlinikPrivat','Klinik Privat',1520,0,1440,950,**P)
put('RekamMedis','Rekam medis',3040,0,1440,950,**P);put('Masuk','Masuk',4560,0,1440,900,**P)
for i,(n,t) in enumerate([('PwaPembuka','Pembuka'),('PwaMasuk','Masuk'),('PwaDashboard','Dashboard'),('PwaJanjiTemu','Janji temu'),('PwaRekamMedis','Rekam medis'),('PwaLainnya','Menu lainnya')]):
    put(n,t+' (HP)',i*470,1400,390,844,**({} if i==0 else dict(is_interactive=True)))
for i,(n,ti,h) in enumerate([('RekamUsg','USG',1120),('RekamPlanning','Planning',950),('RekamTagihan','Tagihan',950)]): put(n,ti,i*1520,3620,1440,h,**P)
put('PwaUsg','USG (HP)',4560,3620,390,844,is_interactive=True);put('PwaTagihan','Tagihan (HP)',5030,3620,390,844,is_interactive=True)
put('Gaya','Dasar gaya',0,2500,1440,730)
json.dump(dict(v=3,createdOnFiles=dict(v=1,at='2026-12-22T03:00:00Z'),title='Monochrome',launch=dict(view='canvas'),pages=[],boards=b,order=list(b),notes=dict(web=dict(x=0,y=-260,text='Web',kind='title1',maxW=1440),pwa=dict(x=0,y=1140,text='PWA DB Staff',kind='title1',maxW=1840),periksa=dict(x=0,y=3360,text='Halaman periksa',kind='title1',maxW=2960)),designSystems=[]),open(f'{R}/project/canvas.json','w',encoding='utf8'),ensure_ascii=False,indent=1)
