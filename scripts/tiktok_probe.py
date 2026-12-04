import asyncio, os
from TikTokApi import TikTokApi

async def main():
    async with TikTokApi() as api:
        await api.create_sessions(
            ms_tokens=[os.environ["TIKTOK_MS_TOKEN"]],
            num_sessions=1, sleep_after=3,
            browser="chromium", headless=False,
        )
        try:
            n = 0
            async for v in api.trending.videos(count=5):
                n += 1
            print("trending ok:", n)
        except Exception as e:
            print("trending failed:", type(e).__name__)

asyncio.run(main())