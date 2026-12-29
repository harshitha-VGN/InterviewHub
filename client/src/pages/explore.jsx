import { useState, useEffect } from 'react';
import ExperienceCard from './experiencecard.jsx';
import axios from 'axios';
import { useNavigate } from 'react-router-dom'; 
const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5050';
function MyExperiences() {
    const [experiences, setExperiences] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const navigate = useNavigate();

    const handleShareExperience = () => {
        navigate('/submitexperience');
    };

    useEffect(() => {
        const fetchExperiences = async () => {
            setIsLoading(true);
            try {
                const response = await axios.get(`${API_URL}/api/experiences`, {
                    params: { page, limit: 20 },
                });
                const data = response.data;
                if (Array.isArray(data)) {
                    setExperiences(data);
                    setTotalPages(1);
                } else {
                    setExperiences(data.experiences || []);
                    setTotalPages(data.totalPages || 1);
                }
            } catch (error) {
                console.error('Error fetching experiences:', error);
            } finally {
                setIsLoading(false);
            }
        };
        fetchExperiences();
    }, [page]);

    if (isLoading) {
        return <h1>Loading...</h1>;
    }

    return (
        <div className="max-w-4xl mx-auto p-4"> 
            <div className="flex justify-between items-center mb-6">
                <h1 className="text-3xl font-bold text-gray-800">Explore Experiences</h1> 
                
                <button 
                    onClick={handleShareExperience}
                    className="bg-indigo-600 text-white px-5 py-2 rounded-lg font-semibold shadow-md hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-opacity-75 transition-all duration-200"
                >
                    Share an Experience
                </button>
            </div>

            {experiences.length === 0 ? (
                <div className="text-center p-10 bg-gray-50 rounded-lg">
                    <h3 className="text-xl text-gray-600">No Experiences Found</h3>
                    <p className="text-gray-500 mt-2">Be the first one to share your journey!</p>
                </div>
            ) : (
                <>
                    <div className="space-y-4"> 
                        {experiences.map((exp) => (
                            <ExperienceCard
                                key={exp._id}
                                username={exp.username}
                                role={exp.role}
                                company={exp.company}
                                experience={exp.experience}
                                createdAt={new Date(exp.createdAt).toLocaleDateString()} 
                            />
                        ))}
                    </div>

                    {totalPages > 1 && (
                        <div className="flex justify-center items-center gap-4 mt-6">
                            <button
                                onClick={() => setPage((p) => Math.max(1, p - 1))}
                                disabled={page <= 1}
                                className="px-4 py-2 rounded-lg bg-white/70 text-gray-800 font-medium shadow hover:bg-white disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                Previous
                            </button>
                            <span className="text-gray-700 font-medium">
                                Page {page} of {totalPages}
                            </span>
                            <button
                                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                                disabled={page >= totalPages}
                                className="px-4 py-2 rounded-lg bg-white/70 text-gray-800 font-medium shadow hover:bg-white disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                Next
                            </button>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}

export default MyExperiences;

