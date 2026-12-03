import asyncio,time
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome')
        pg=await b.new_page()
        logs=[];pg.on('console',lambda m:logs.append((m.type,m.text[:160])));pg.on('pageerror',lambda e:logs.append(('pageerror',str(e)[:300])))
        t=time.time();await pg.goto('file:///home/claude/t5r41/delivery-4/triton5-netbsd.html')
        await pg.wait_for_function('window.__t5NetbsdReady===true',timeout=180000);print('ready',round(time.time()-t,1))
        for cmd in ['ls -l /home','cat /home/readme.txt','sort /home/fruits.txt','wc /home/fruits.txt','echo kehai was here']:
            t=time.time()
            r=await pg.evaluate(f"(async()=>{{const r=await runNetbsdCommand({cmd!r});return JSON.stringify(r).slice(0,400)}})()")
            print(cmd,'->',r,round(time.time()-t,1),'s')
        print('errors:',[l for l in logs if l[0] in ('error','pageerror')][:10])
        await b.close()
asyncio.run(main())
